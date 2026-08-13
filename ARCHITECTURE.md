# Architecture — tsx-to-webcompiler

This is the living architecture/decision record for the project. It is updated as
decisions are made or revised. See the end of this document for open questions.

## 1. Project Definition

A compiler that turns TSX components — authored with compile-time, signal-based
fine-grained reactivity — into standalone, dependency-free native Custom Elements
that can be consumed from plain HTML/JS, or from any other framework, with no
framework runtime shipped alongside them.

## 2. Target Users

Design-system / component-library authors whose components need to be consumed by
framework-less projects or by teams on a *different* framework than the author uses.
Not positioned as a general-purpose app-development framework.

## 3. Core Value Proposition

TSX authoring ergonomics + Solid-style compiled reactivity, output as a real Custom
Element with (near) zero runtime overhead. This is a narrow but real gap: Stencil
already does "TSX → Custom Element" but via a VDOM internally; Lit does "small
runtime → Custom Element" but via dirty-checked template parts, not TSX; Solid does
fine-grained compiled reactivity, but targets its own runtime rather than standalone
Custom Elements. Nobody currently combines TSX + compile-time fine-grained reactivity
+ zero-framework-runtime Custom Element output.

**Positioning:** deliberately a smaller, experimental project. Not required to match
Stencil's production maturity, browser-quirk coverage, or ecosystem breadth in v0.1.

## 4. Architecture / Mental Model

```text
Author writes TSX (.tsx file)
        ↓
[COMPILE TIME]
TypeScript Compiler API — parse + type-check
        ↓
Custom JSX transform (jsxImportSource, NOT React's)
        ↓
Component IR (props schema, reactive bindings, static vs dynamic DOM parts)
        ↓
Reactivity analysis (which expressions are reactive, which DOM nodes/attrs they touch)
        ↓
Code generation:
  - static DOM → cloned <template> or direct createElement calls
  - dynamic bindings → minimal update functions bound to signals
  - class extends HTMLElement wrapper (lifecycle, attrs↔props, events)
        ↓
CSS processing (Constructable Stylesheets, injected into Shadow DOM)
        ↓
[OUTPUT] Single ES Module per component
  - imports a small shared runtime (signals, helpers) — tree-shakeable
  - registers itself: customElements.define('my-counter', MyCounterElement)
        ↓
[RUNTIME, IN BROWSER]
Native Custom Elements registry, native Shadow DOM, native DOM APIs
+ small runtime module for signal plumbing only
        ↓
[CONSUMPTION]
<script type="module" src=".../counter.js"></script>
<my-counter></my-counter>
```

There is no separate "Web Component" artifact between compiler and JS module — the
compiler's output *is* the Web Component definition, expressed as a JS module.

## 5. Component Model

**Inputs (props):** A single typed prop declaration in TSX drives both authoring and
consumption. The compiler decides per-prop, from its TypeScript type, whether it is:
- attribute + property reflected (`string | number | boolean`), or
- property-only, never serialized to an attribute (objects, arrays, functions).

```html
<user-card name="John"></user-card>        <!-- primitive: attribute -->
```
```js
el.user = userObject;                       // complex value: property only
```

**Outputs (events):** `CustomEvent` only. No callback-prop convention. Authors write
`onsave={handler}`-shaped sugar in TSX; the compiler lowers it to
`this.dispatchEvent(new CustomEvent('save', {detail, bubbles: true, composed: true}))`.
Consumers use standard `addEventListener`. No stashed function-prop callbacks — they
aren't discoverable/interceptable the way real DOM events are.

**Children/slots:** native `<slot>` / light DOM projection. `{props.children}` compiles
to `<slot></slot>`; named slots map to `slot="name"` on the consumer side. No render-prop
/ function-as-children pattern (no native equivalent, so it's excluded).

**Lifecycle:**

| Native callback | Authoring exposure |
|---|---|
| `constructor` | Not exposed — compiler-generated |
| `connectedCallback` | `onMount(() => {...})` |
| `disconnectedCallback` | `onCleanup(() => {...})` |
| `attributeChangedCallback` | Not exposed — wired internally to update the corresponding signal |
| Reactive updates | No "component re-render" hook — individual signal-driven DOM patches instead |

## 6. Reactivity

**Model:** compiler-tracked signals with direct DOM binding (Solid-style), not a VDOM,
not dirty-checked template parts, not Proxy-based reactive objects.

**Signal read syntax:** function-call style.
```tsx
const [count, setCount] = signal(0);
// read: count()   write: setCount(1)
```

At compile time, the compiler statically determines which JSX expressions reference
which signals, which DOM node/attribute each expression maps to, and generates a
direct subscription (`effect()`) that mutates only that DOM node — no re-render
function, no diffing.

**v0.1 recognized reactive patterns:** text interpolation, attribute/property binding,
static event handlers, conditional rendering (`&&`, ternary) via a comment-node anchor.

**Explicitly deferred:** `.map()` / list rendering (keyed reconciliation is a
substantial separate feature). If used in v0.1, the compiler must emit a clear
compile-time error, not silently misbehave.

**Known sharp edge:** props/signals must be accessed through the call/accessor, not
destructured, or reactivity silently breaks. Needs prominent documentation and ideally
a lint rule.

## 7. TSX Semantics

- Custom `jsx`/`jsxs` runtime via `jsxImportSource` (same mechanism Preact/Solid/Vue
  use) — **not** React-compatible JSX (no synthetic events, no `key` reconciliation,
  no children-as-props-object).
- The `jsx()` calls TypeScript emits are compile-time markers only; nothing resembling
  `jsx('button', {...})` ships to the browser. Our compiler walks the JSX tree and
  emits direct DOM-construction code.
- Event handler names are lowercase and native (`onclick`, not `onClick`), compiling
  to a direct `addEventListener('click', ...)` — no synthetic event wrapping.
- Every top-level exported component compiles to a registered Custom Element. Non-
  element helper functions that merely return JSX (inline control-flow helpers) are a
  separate, explicitly-marked primitive — never inferred implicitly.

## 8. Compiler Architecture

```text
.tsx source
  → TypeScript Compiler API (ts.Program + TypeChecker) — parse + type-check
  → Custom JSX/TSX tree walk
  → Component IR (prop schema, static DOM template, reactive binding list,
     event handler list, unsupported-pattern → compile error)
  → CSS extraction/scoping
  → Code generation → JS module source
  → .js output + .d.ts + manifest.json (docs/tooling artifact only)
```

**Tooling choice:** TypeScript Compiler API for parsing + type-checking (required —
the attribute-vs-property reflection decision needs real type information, which
Babel/SWC don't provide as directly). esbuild for bundling and the dev server only,
not for the semantic compiler stage. This mirrors Stencil's own approach.

`.tsx`-only authoring (no plain `.jsx`) is an acceptable v0.1 constraint since type
information is structurally required for prop reflection.

## 9. Runtime Architecture

```text
runtime/
├── signal.ts   — signal(), effect(), memo()      (~1KB)
├── dom.ts       — anchor/insert/remove helpers for conditionals (~0.5KB)
├── element.ts   — base HTMLElement class: attr↔prop reflection, event dispatch,
│                   Shadow DOM attach, lifecycle wiring
└── list.ts       — keyed reconciliation for .map() (POST-MVP, not in v0.1)
```

Independent named exports (not a monolithic class) so unused pieces tree-shake away —
e.g. a component with no reactive bindings never imports `signal.ts`. Target: low
single-digit KB gzipped for the full runtime, verified via a CI bundle-size budget.

Delegated entirely to the browser: Custom Elements registry, Shadow DOM, CustomEvent,
attribute observation.

## 10. Styling Model

**Default: Shadow DOM + Constructable Stylesheets (`adoptedStyleSheets`).** One
`CSSStyleSheet` object compiled per component, shared (not re-parsed) across all
instances. CSS custom properties (pierce Shadow DOM by design) and `::part()` are the
*only* sanctioned customization surfaces — no arbitrary-CSS injection escape hatch.

**Known limitation (documented, not silently discovered):** global utility-class
frameworks (Tailwind, Bootstrap) do not penetrate Shadow DOM internals.

**SSR implication (deferred concern):** Constructable Stylesheets are client-side JS;
server rendering would need inline `<style>` inside Declarative Shadow DOM instead.

## 11. Distribution Model

npm publish as source of truth (versioning/dependency resolution come free) + existing
CDNs (unpkg, jsDelivr, esm.sh) serving the ESM output directly — no custom
registry, no custom CDN in v0.1. Import maps are the recommended mechanism for
bare-specifier imports from plain HTML. `manifest.json` is a build output artifact for
IDE tooling/docs, not a runtime/distribution mechanism.

## 12. CLI / Developer Experience

```bash
create-my-components   # scaffold: src/, tsconfig.json (jsxImportSource preset), package.json
my-components dev       # compile-on-change dev server + demo harness per component
my-components build     # compile src/*.tsx → dist/*.js + .d.ts + manifest.json
```

`preview`/`analyze` deferred — `dev` covers manual preview; bundle analysis has
existing generic tools (`esbuild --metafile` + a visualizer).

## 13. Interoperability

| Consumer | Status |
|---|---|
| Plain HTML/JS | Primary target, zero friction |
| PHP/Laravel/Rails/Django/WordPress | Trivial — just HTML + a `<script type="module">` |
| Vue/Angular/Svelte | Good native Custom Element interop in all three |
| React (≤18) | Works, with documented caveats — non-string props/custom events historically need manual `ref` + `addEventListener`; React 19 improves but doesn't fully resolve this |
| Forms | Real gap unless a component implements form-associated Custom Element APIs (`ElementInternals`) — **deferred to post-MVP**, no input-like MVP component needs it yet |

Not promising seamless React interop as a v0.1 goal; stated as "works, with caveats."

## 14. Accessibility

Non-negotiable inclusions once any interactive/input component exists (post-MVP):
- Semantic HTML preferred by convention; framework doesn't privilege `<div onclick>`.
- Form-associated Custom Elements (`static formAssociated = true`, `ElementInternals.
  setFormValue()`) as a first-class base-class feature when needed.
- `ElementInternals` delegated ARIA reflection to work around Shadow DOM breaking
  `<label for>` across the boundary.
- `delegatesFocus: true` as the default for interactive components' Shadow Root.

None of this requires inventing new APIs — it's "use `ElementInternals` correctly by
default," surfaced through the base runtime class.

## 15. SSR

**Explicitly excluded from v0.1.** Declarative Shadow DOM is the right future
mechanism, but requires the compiler's generated code to run server-side in Node, a
second CSS-delivery path, and a hydration strategy — a second project's worth of
scope. Progressive enhancement isn't harmed: components render client-side after
module load, same as any client-rendered Custom Element today.

## 16. MVP (v0.1) Scope

**The question v0.1 must answer:** Can a developer write a TSX component and consume
the resulting Custom Element from a plain HTML file, with working reactive
text/attribute updates and conditional rendering?

**Included:** custom-`jsxImportSource` TSX authoring; typed prop reflection;
`signal()`/`effect()` reactivity; compiler support for static markup, text
interpolation, attribute/property bindings, event handlers, conditional rendering;
Shadow DOM + Constructable Stylesheets + CSS custom properties; `onMount`/`onCleanup`;
named + default slots; `CustomEvent`-based outputs; CLI `dev` + `build`; one ES module
per component + `.d.ts` + `manifest.json`; npm/CDN distribution.

**Excluded (with reason):**

| Feature | Why excluded |
|---|---|
| `.map()` / list rendering | Keyed reconciliation is a substantial separate feature |
| Form-associated Custom Elements | No input-like MVP component needs it yet |
| SSR / hydration | Second project's worth of scope |
| Component registry / hosted CDN | Existing infra already covers this |
| Visual editor / devtools extension | Explicit non-goal |
| React-JSX compatibility | Contradicts the chosen reactivity model |
| Global/scoped-class CSS | Shadow DOM + Constructable Stylesheets is the only supported path |
| Multi-framework wrapper packages | Native Custom Element interop is the interop story |

**Example project:** `Counter.tsx` — a signal, a text binding, an event handler, a
conditional. See §18 for the full worked example.

## 17. Repository Structure

```text
packages/
├── compiler/       # TS Compiler API-based TSX → Component IR → JS codegen
│   depends on: types
├── jsx-runtime/     # jsx()/jsxs() factories read by tsc's JSX transform — compile-time only, never shipped
│   depends on: types
├── runtime/         # signal.ts, dom.ts, element.ts — ships to the browser, zero deps
├── cli/             # `dev`/`build`, wraps compiler + esbuild
│   depends on: compiler, runtime
├── types/           # shared TS types: Component IR shape, prop/event schema types
```

`runtime` is deliberately dependency-free so its bundle size is independently
auditable via a CI size budget. `jsx-runtime` is separate from `runtime` specifically
so a compile-time-only artifact can never be accidentally bundled into browser output.
No `devtools` package — ecosystem tooling is out of scope until the core is proven.

## 18. End-to-End Example

**Authoring** — `Counter.tsx`:
```tsx
export default function Counter() {
  const [count, setCount] = signal(0);

  return (
    <button onclick={() => setCount(count() + 1)}>
      Count: {count()}
    </button>
  );
}
```

**Compilation** — approximate generated output (`counter.js`):
```js
import { signal, effect } from '@my-lib/runtime';

const _tmpl = document.createElement('template');
_tmpl.innerHTML = '<button>Count: </button>';

class MyCounterElement extends HTMLElement {
  constructor() {
    super();
    const [count, setCount] = signal(0);
    const root = this.attachShadow({ mode: 'open' });
    const node = _tmpl.content.cloneNode(true);
    const button = node.firstChild;
    const textNode = document.createTextNode('');
    button.appendChild(textNode);

    button.addEventListener('click', () => setCount(count() + 1));
    effect(() => { textNode.data = `Count: ${count()}`; });

    root.appendChild(node);
  }
}

customElements.define('my-counter', MyCounterElement);
```

**Distribution:** published as `@acme/components` on npm; served via
`https://esm.sh/@acme/components/counter` or self-hosted `dist/counter.js`; a
`manifest.json` documents `<my-counter>`'s prop/event schema for tooling.

**Consumer:**
```html
<script type="module" src="https://esm.sh/@acme/components/counter"></script>

<my-counter></my-counter>
```

**Interaction from vanilla JS** (general pattern, for a future component with
props/events):
```js
const counter = document.querySelector('my-counter');
counter.addEventListener('increment', (e) => console.log('new count:', e.detail));
```

## 19. Competitive Analysis

| Concern | Our approach | Existing solution |
|---|---|---|
| Authoring | TSX, custom JSX runtime, signal-based | Lit: tagged templates. Stencil: TSX + decorators. React: TSX + hooks/VDOM |
| Runtime | Signals + DOM anchors only (~1–3KB) | Lit ~5KB. Stencil similar via its own runtime. React/Preact 3–45KB |
| Output | Standalone Custom Element, zero framework dependency | Stencil/Lit: same goal via VDOM/template-diffing. React web-component export: still carries React runtime |
| Bundle size | Smallest in the compiled-Custom-Element category (claim to verify via CI budget) | Stencil/Lit larger due to generic diffing runtime |
| Browser compatibility | Modern evergreen browsers | Comparable to Lit/Stencil; React has broader legacy reach via polyfills |
| Reactivity | Compile-time fine-grained, no re-render function | Stencil: VDOM re-render. Lit: re-render + part-diff. Solid: same idea, targets its own runtime |
| DX | Good TS inference (if implemented well), immature tooling vs. incumbents | Lit/Stencil/React have years of IDE/lint/devtools maturity |
| Framework independence | Full — zero framework runtime dependency | Stencil/Lit: same claim, true. React/Vue/Svelte web-component modes: partial |
| SSR | None in v0.1 (explicit deferral) | Lit: DSD support. Stencil: SSR/hydration story. React/Vue/Svelte: mature SSR |
| Ecosystem | None — new, single-maintainer scale | All incumbents have production track records and community components |

## 20. Major Risks / Architectural Traps

| Trap | Mitigation |
|---|---|
| Recreating React | No VDOM, no synthetic events, no reconciliation |
| Excessive runtime size | Zero-dependency `runtime` package + CI bundle-size budget |
| Complicated reactivity | Function-call signal reads, no dependency arrays, minimal v0.1 pattern set |
| Poor Web Component interop | `CustomEvent`-only output boundary, no callback-prop convention |
| Hydration complexity | Avoided by deferring SSR entirely |
| Shadow DOM limitations (global CSS, forms, focus) | Documented explicitly; form-association deferred, not ignored |
| TSX incompatible with normal JSX tooling | Standard `jsxImportSource` mechanism — Prettier/ESLint/TS work unmodified |
| Hard-to-debug compiled output | Generated code stays readable (named vars, no pre-bundling minification) |
| Excessive compiler magic | Unsupported patterns throw a compile error instead of silently misbehaving |
| Bad TypeScript inference | Compiler generates per-component `.d.ts` rather than relying on generic inference |
| Versioning / dependency duplication | Left to npm's existing semver + dedup |
| Event/property inconsistency | Single source of truth: TSX prop type determines attribute/property/event behavior |

## 21. Open Architectural Questions

- Exact keyed-list reconciliation design (post-MVP, once `.map()` support is scoped).
- Eventual `ElementInternals`/form-association API shape for input-like components.
- Whether/when SSR + Declarative Shadow DOM gets revisited.
- Final bikeshed on `signal()`/`state()` naming and the exact destructured-tuple vs.
  object-return API shape.

## 22. Recommended Implementation Order

1. `runtime`: signal primitives + base `HTMLElement` class
2. `jsx-runtime` + minimal compiler for static markup only
3. Compiler: text/attribute binding codegen
4. Compiler: conditional-rendering codegen
5. CSS/Shadow DOM pipeline (Constructable Stylesheets)
6. CLI `build`
7. CLI `dev`
8. Example project (`Counter.tsx`) + manifest generation

## 23. Definition of Done for v0.1

The `Counter.tsx` example compiles via `my-components build`, produces a working
`<my-counter>` Custom Element, and is demonstrably consumable from a plain `.html`
file with no bundler and no framework — verified by an actual browser test, not just
a successful build.
