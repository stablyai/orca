# Slack cards

## When to use

Use a card in Slack only when a visual makes the message clearer than plain text. A chart can reveal a trend, a structured table can make exact values easier to compare, and a visual comparison can make meaningful differences easier to spot.

## When not to use

Use plain text for routine replies, short status updates, simple lists and brief explanations. Skip the card when the formatting would only decorate an answer that's already clear.

## Sending a card

Generate a fresh UUID for each card you send and use it in the filename `slack-card-UUID.json`. Replace `UUID` with the value you generated before saving one JSON object with your file-writing tool. Threads share the bot's folder, so choose a new UUID if the path already exists.

- In the Slack thread that woke you, run `ORCA bot reply --card-file '<your unique card path>'` on its own. Give the takeaway in your final message or use `NO_REPLY` if the card answers everything.
- To send proactively to a Slack DM, channel or thread, run `ORCA slack post '<place|@person>' --card-file '<your unique card path>'`. Optional text becomes the first text block and counts toward the card limits. Send the card immediately because `--at` supports text only.

Validation reports up to 20 issues at a time. If it prints issues, shorten or downsample the data, keep the planned visuals, and retry with your draft. Remove your draft once the card posts.

The card has a `title` (up to 150 characters), an optional `subtitle` (up to 3,000), and an ordered `blocks` array with at least one block. The title, optional subtitle and each entry in `blocks` count toward the 50-block limit. The estimated fallback text can be at most 39,000 characters. Use only the keys below. Strings are trimmed and measured in Unicode code points, and must be non-empty except for table cell strings. Numbers must be finite. Use ordinary Markdown in `subtitle`, `text` and field `value`, just as in text replies.

- `text` with `text` (up to 3,000 characters) for a paragraph. Set `muted: true` for a short context line.
- `fields` with `fields: [{label, value}]` for key facts. Use 1–10 entries per block. Each formatted field (`*label*` plus a newline and `value`) can be up to 2,000 characters.
- `table` with `caption` (required, up to 150 characters), `columns` (1–20 header strings) and `rows` (1–100 data rows) for exact comparisons. The header from `columns` is separate from the data rows. Each row must match the column count. Cells are strings or numbers. Headers and cells together can be up to 10,000 characters, counting numbers as strings. Use at most one table per card.
- `chart` with `title` (up to 50 characters) and a `chart` object. Use at most two charts per card.
  - `kind: "pie"` with `segments: [{label, value}]` for shares of a whole. Use 1–12 segments with unique labels up to 20 characters and values greater than zero.
  - `kind: "bar"`, `"line"` or `"area"` with `categories` and `series: [{name, values}]` for comparisons or trends. Use 1–20 unique categories and 1–12 uniquely named series. Category labels and series names can be up to 20 characters. Give each series one value per category, in the same order. Optional `xLabel` and `yLabel` can be up to 50 characters each.
- `image` with `url` (up to 3,000 characters) and `alt` (up to 2,000) for a visual. Use a public HTTPS image Slack can fetch.
- `divider` to separate groups of related blocks.
- `links` with `links: [{label, url}]` for 1–25 link buttons. Labels can be up to 75 characters and HTTP or HTTPS URLs up to 3,000. Cards support URL buttons only. Interactive buttons, canvases and inputs are unsupported.

## Deploy status example

```json
{
  "title": "Deploy status",
  "subtitle": "**Production** rollout complete",
  "blocks": [
    {
      "type": "fields",
      "fields": [
        { "label": "Result", "value": "Healthy" },
        { "label": "Duration", "value": "6 minutes" }
      ]
    },
    {
      "type": "table",
      "caption": "Services",
      "columns": ["Service", "Version", "Status"],
      "rows": [
        ["API", "2.8.0", "Healthy"],
        ["Worker", "2.8.0", "Healthy"]
      ]
    },
    {
      "type": "chart",
      "title": "Median response time",
      "chart": {
        "kind": "bar",
        "categories": ["Before", "After"],
        "series": [{ "name": "API", "values": [142, 116] }],
        "yLabel": "Milliseconds"
      }
    },
    {
      "type": "links",
      "links": [{ "label": "View rollout", "url": "https://example.com/deploys/2.8.0" }]
    }
  ]
}
```
