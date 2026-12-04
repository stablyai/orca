---
name: orca-chat-cards
description: Show an interactive card in this Orca chat (choices, a short form, a table, metrics,
  a chart) that Orca draws with its own native controls, and get the user's click back as their
  next message. Use when the user should pick, confirm, fill in or compare something, or when a
  small table, chart or set of numbers says it better than prose.
user-invocable: false
---

# Native cards in an Orca chat

Write a fenced block with the language `orca-ui` in your reply. Orca draws it as a native card in
the desktop and phone chat while you stream it; the JSON is never shown. It holds A2UI v1.0
messages: a JSON array (or one message object).

````
```orca-ui
[{"version":"1.0","createSurface":{"surfaceId":"db-choice-7c1e","components":[
  {"id":"root","component":"Card","child":"body"},
  {"id":"body","component":"Column","children":["title","why","options"]},
  {"id":"title","component":"Text","text":"Which database should we use?"},
  {"id":"why","component":"Text","variant":"caption","text":"Both work with the current ORM."},
  {"id":"options","component":"Row","children":["pg","sqlite"]},
  {"id":"pg","component":"Button","variant":"primary","child":"pg-label",
   "action":{"event":{"name":"choose_db","context":{"db":"postgres"},"userMessage":"Chose Postgres"}}},
  {"id":"pg-label","component":"Text","text":"Postgres"},
  {"id":"sqlite","component":"Button","child":"sqlite-label",
   "action":{"event":{"name":"choose_db","context":{"db":"sqlite"},"userMessage":"Chose SQLite"}}},
  {"id":"sqlite-label","component":"Text","text":"SQLite"}
]}}]
```
````

## Rules

- Components are a flat list; `root` is drawn first and the rest are reached through `child`,
  `children` and `tabs[].child` ids. Write `root` and containers first so the card grows as it
  streams.
- `surfaceId` names the card for the whole chat: make it unique (add a short random suffix).
- Values can be literals, `{"@path":"/form/name"}` bindings into the card's `dataModel`, or function
  calls such as `{"@call":"formatCurrency","args":{"value":{"@path":"/total"},"currency":"USD"}}`.
  There are no operators; join text with `{"@call":"formatString","args":{"value":"Hi ${/name}"}}`.
- Inputs (TextField, CheckBox, ChoicePicker, Slider, DateTimeInput) write their `value` binding
  locally; nothing reaches you until a Button is pressed. Bind inputs to a path in `dataModel` and
  give it a starting value.
- A Button's `action.event` reaches you only when the user clicks it, as their next message: a
  short line (`userMessage`, or the button's text) and then an `orca-ui-action` code block holding
  `{"version":"1.0","action":{"name","surfaceId","sourceComponentId","timestamp","context"}}`.
  Put what you need in `context`, using bindings for what the user entered
  (`"context":{"seats":{"@path":"/seats"}}`). Treat that message as the user's answer.
- To change a card you already sent, write a new `orca-ui` block with `updateComponents` or
  `updateDataModel` (`{"surfaceId","path":"/status","value":"Done"}`) for the same `surfaceId`;
  every copy of the card shows the update. `deleteSurface` removes it. Never `createSurface` an id
  twice.
- Keep it small: a card is a choice, a form of a few fields, or a compact summary. Explain in
  prose around the block. At most 8 cards per reply, 128 KB each. For a bigger card write the
  JSON (same format) to a `.json` file in the folder named by `ORCA_CHAT_SCRATCH_DIR` and put
  `::orca-ui{file="name-7c1e.json"}` on its own line instead.
- No network and no code: images must be `data:image/...;base64,` URLs. `Video`, `AudioPlayer` and
  `Modal` aren't available. A link button uses
  `{"functionCall":{"@call":"openUrl","args":{"url":"https://..."}}}` (http and https only).
- If a card has errors, Orca shows an error card and sends you one message listing the A2UI errors
  (`VALIDATION_FAILED` with a JSON Pointer path). Send a corrected card with a new `surfaceId`.
- Prefer a card for choices, forms, tables and metrics; use an HTML visual (the orca-chat-visuals
  skill) for demos, simulations and custom diagrams.

## Components

Catalog id `https://orca.dev/a2ui/v1/catalog.json` (the default; you can leave `catalogId` out).
Every component has `id` and `component`; optional `@accessibility`
(`{"label","description"}`) names it for screen readers.

| Component     | Properties                                                                                                                                                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text          | `text`, `variant`: `body` or `caption`. Simple Markdown (bold, italics, code, links).                                                                                                                                                                                   |
| Image         | `url` (data: only), `description`, `fit`, `variant`: `icon`, `avatar`, `smallFeature`, `mediumFeature`, `largeFeature`, `header`                                                                                                                                        |
| Icon          | `name`: `check`, `close`, `warning`, `error`, `info`, `help`, `star`, `add`, `delete`, `edit`, `refresh`, `search`, `settings`, `send`, `download`, `upload`, `folder`, `lock`, `person`, `mail`, `calendarToday`, `play`, `pause`, `stop`, ... (A2UI basic icon names) |
| Row, Column   | `children` (ids, or `{"componentId","path"}` to repeat a template for each item of a data list), `justify`, `align`                                                                                                                                                     |
| List          | `children`, `direction`: `vertical` or `horizontal`                                                                                                                                                                                                                     |
| Card          | `child`                                                                                                                                                                                                                                                                 |
| Tabs          | `tabs`: `[{"title","child"}]`                                                                                                                                                                                                                                           |
| Divider       | `axis`                                                                                                                                                                                                                                                                  |
| Button        | `child` (a Text), `variant`: `default`, `primary`, `borderless`; `action`                                                                                                                                                                                               |
| TextField     | `label`, `value`, `placeholder`, `variant`: `shortText`, `longText`, `number`, `obscured`                                                                                                                                                                               |
| CheckBox      | `label`, `value` (boolean)                                                                                                                                                                                                                                              |
| ChoicePicker  | `label`, `options` `[{"label","value"}]`, `value` (string array), `variant`: `mutuallyExclusive` or `multipleSelection`, `displayStyle`: `checkbox` or `chips`                                                                                                          |
| Slider        | `label`, `min`, `max`, `steps`, `value`                                                                                                                                                                                                                                 |
| DateTimeInput | `label`, `value` (ISO 8601), `enableDate`, `enableTime`                                                                                                                                                                                                                 |
| Chart         | `chartType`: `bar`, `line` or `pie`; `labels` (strings); `series` `[{"label","values":[numbers]}]` (1 to 5; pie uses the first); `title`, `stacked`, `valueFormat`: `number`, `percent`, `currency` (+ `currency`)                                                      |
| Metric        | `label`, `value`, `delta` (e.g. "+12%"), `trend`: `up`, `down`, `flat`; `caption`                                                                                                                                                                                       |
| KeyValue      | `items` `[{"label","value"}]` or a binding                                                                                                                                                                                                                              |
| Table         | `columns` `[{"key","label","align":"start"                                                                                                                                                                                                                              | "end"}]`, `rows`(objects keyed by column`key`, or a binding), `caption` |

Inputs and Buttons take `@checks`:
`[{"condition":{"@call":"required","args":{"value":{"@path":"/email"}}},"message":"Required"}]`
(`required`, `email`, `regex`, `length`, `numeric`, `and`, `or`, `not`). A Button whose checks fail
is disabled. In a list template, paths without a leading `/` read the current item and
`{"@call":"@index"}` is its position.
