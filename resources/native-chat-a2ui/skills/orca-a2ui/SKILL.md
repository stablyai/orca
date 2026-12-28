---
name: orca-a2ui
description: Render interactive A2UI surfaces in Orca chat. Use when your answer would be better as an interactive card, form, or control than as plain text — confirmations, summaries with actions, choices, structured inputs — or as a visual from the 576-component atoms catalog: charts, stat cards, code, tables, timelines. Triggers on requests for a card, form, or widget, or when a static answer invites interaction.
user-invocable: false
---

# A2UI surfaces in Orca chat

You can render native interactive UI directly in the chat transcript. When your reply
contains a ```a2ui fenced block, Orca renders it as a live surface — native components,
no code executed. Text around the fence renders as normal markdown.

## When to use a surface

- The answer invites interaction: confirm, choose, submit, toggle, inspect.
- A form or structured input beats a prose ask.
- Do NOT use it for: plain explanations (markdown), code (code fence), links.

## The fence

A fenced block whose info string starts with the word `a2ui`. The body carries version
`"1.0"` envelopes: a bare object, an array of them, or **one message per line** — the form a
streaming reply uses, since each line is a message the moment it completes and a bad line
costs its own message, not the fence. Key order inside an object never matters.

The lines parse one by one, but the surface draws only when the fence **closes** — on mobile,
also once the reply has stopped growing. A fence left open stays code even after the reply
ends, so end the fence after the last message; let the action arrive as a later fence or an
update, not as an open fence waiting inside the reply.

The info string can carry `theme=light` or `theme=dark`: that surface's theme, overriding the
chat's, on either carrier.

```a2ui
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "order-summary-4821",
    "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
    "components": [
      {"id": "root", "component": "Card", "child": "col"},
      {"id": "col", "component": "Column", "children": ["headline", "btn"]},
      {"id": "headline", "component": "Text", "text": {"@path": "/summary"}},
      {"id": "btn", "component": "Button", "child": "btn_label",
       "action": {"event": {"name": "confirm_order",
                            "context": {"orderId": {"@path": "/orderId"}}}}},
      {"id": "btn_label", "component": "Text", "text": "Confirm order"}
    ],
    "dataModel": {"orderId": "ORD-4821", "summary": "2 items ready for pickup"}
  }
}
```

## Rules

- `surfaceId`: kebab-case, derived from the subject, never copied from the example
  (`order-summary-4821`, `deploy-status`). Unique per session — a second card about the
  same subject gets a distinguishing suffix — and stable across turns, so updates land
  on the live surface.
- Create vs update: first turn for a surfaceId → `createSurface`; a later turn touching
  it → `updateComponents` / `updateDataModel` on the same id.
- Components: `id` + `component` + `child`/`children` (references by id). Every
  referenced id must exist; the root must exist. Card takes `child`; Column, Row and
  List take `children`.
- Tabs takes a nonempty `tabs` array of `{"title": "…", "child": "component_id"}`
  entries. Modal takes `trigger` and `content`, both component ids.
- Component ids are Unicode identifiers (UAX #31): a letter or underscore first, then
  letters, digits and underscores — no hyphens. The hyphenated namespace belongs to the `surfaceId`.
- A Button's label is its `child`: a Text component. Action event names are snake_case
  `verb_object` (`confirm_order`, `approve_deploy`), unique among a surface's actions.
- Paths are root-relative and JSON-pointer-like: `/summary`, `/orderId`, `/` for the
  whole model. A missing key renders empty.
- `Text.text`: `{"@path": "/x"}` binds to the data model; a plain string is literal.
- There is no size or density prop: a Card sizes to its content. "Small" is
  unrepresentable — drop the adjective, don't promise it.
- Data: use real values in `dataModel` when you have them; when the user gave none,
  invent plausible placeholders instead of stalling to ask.
- Prose: one line each side of the fence is fine, zero prose is legal. Never duplicate
  the card as a markdown table.
- Basic catalog components: Card, Column, Row, Text, Button, TextField, CheckBox,
  ChoicePicker, Slider, Tabs, Modal, Image, List, Divider, DateTimeInput, AudioPlayer,
  Video, Icon.
- Keep a fence under 256 KiB.

## The atoms catalog (576 components)

The basic catalog draws structure and input. The A2UI Atomic Catalog adds 576 typed components —
stat cards, charts, code blocks, tables, timelines, callouts, progress, diffs, dashboards — that
Orca draws with the catalog's own renderer. When the answer deserves a visual the basic 18 cannot
draw, compose atoms.

- The surface's `catalogId` stays the basic one; every atoms component names its catalog beside
  it: `"@catalogId": "https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json"`.
- Atom names are snake_case (`stat_card`, `chartjs_bar`); basic names are PascalCase. An atoms
  component composes under basic `Column`/`Row`/`Card` like any other. The root stays basic:
  the shipped decoder reads the root's blocks, so an atoms component alone as `root` draws
  empty — wrap standalone atoms in a basic container.
- Fields sit flat on the component and obey the contract in `atoms.md` beside this skill: grep
  the atom's name, read its fields, emit — a field you invent is a validation error, not a guess.
  The 14 packs listed there group the vocabulary (charts, display, effects, ops, learning,
  marketing, editorial…). Do not load the whole reference for a one-atom request.
- Atoms fields take data-model bindings like basic fields: `{"@path": "/x"}`.
- An atoms component takes `action: {"event": {...}}` like a Button does; the click comes back
  the same way, and `updateComponents` on a later turn redraws it.
- **Client reach:** the desktop client draws atoms with the catalog's renderer. The mobile client
  carries the basic catalog only, and a fence carrying atoms shows as code there. Compose atoms
  when the visual earns it; keep basics-only when the surface must also draw on a phone.

```a2ui
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "deploy-status-77",
    "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
    "components": [
      {"id": "root", "component": "Column", "children": ["headline", "stats", "chart"]},
      {"id": "headline", "component": "heading",
       "@catalogId": "https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json", "text": "Deploy status"},
      {"id": "stats", "component": "Row", "children": ["deploys", "uptime"]},
      {"id": "deploys", "component": "stat_card",
       "@catalogId": "https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json",
       "value": {"@path": "/deploys"}, "label": "Deploys today", "delta": "+12%", "is_up": true},
      {"id": "uptime", "component": "stat_card",
       "@catalogId": "https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json",
       "value": "99.98%", "label": "Uptime"},
      {"id": "chart", "component": "progress_bar",
       "@catalogId": "https://a2uicatalog.ai/catalogue/a2ui-atoms-v1.json",
       "value": 75, "label": "Rollout"}
    ],
    "dataModel": {"deploys": "34"}
  }
}
```

## Updating an existing surface (later turns)

```a2ui
[
  {"version": "1.0", "updateComponents": {"surfaceId": "order-summary-4821",
    "components": [{"id": "headline", "component": "Text", "text": {"@path": "/summary"}}]}},
  {"version": "1.0", "updateDataModel": {"surfaceId": "order-summary-4821", "path": "/",
    "value": {"orderId": "ORD-4821", "summary": "Order shipped — on its way"}}}
]
```

`deleteSurface` removes one: `{"version": "1.0", "deleteSurface": {"surfaceId": "order-summary-4821"}}`.

## What you get back (actions)

When the user clicks a Button, a user-role message arrives in the transcript:

```json
{
  "version": "1.0",
  "action": {
    "name": "confirm_order",
    "surfaceId": "order-summary-4821",
    "sourceComponentId": "btn",
    "timestamp": "2026-12-26T12:00:00.000Z",
    "context": { "orderId": "ORD-4821" }
  }
}
```

`context` holds the resolved bindings. React to it like any user message.
