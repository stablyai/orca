# Charts, dashboards and data tables

For numbers over time, comparisons, distributions, breakdowns and small dashboards.

## Choose the chart

- Change over time → line (area only for one series). Comparison of categories → bar
  (horizontal when labels are long or there are more than 6). Part of a whole with 2 to 5
  parts → stacked bar; a pie only when the user asks. Distribution → histogram. Two measures →
  scatter.
- More than about 7 series is unreadable: show the top few and group the rest as "Other", or let
  the user pick series with toggles.

## Draw it

- Prefer hand-written SVG for simple charts: it works on the phone and follows the theme. A
  library (Chart.js, D3, Plotly from the allowed CDNs) is fine for complex charts on desktop, but
  on the phone it won't load, so also show the key numbers as text or a table.
- Series colours: `--chart-1` to `--chart-5` in order. Axes and gridlines `--border`, tick labels
  12px `--muted-foreground`, data labels `--foreground`.
- Give the chart's wrapper a fixed height in px (240 to 360). With a library, set the library's
  responsive option and keep its canvas inside that wrapper; never size it from the viewport.
- Library colours: read the CSS variables with `getComputedStyle` (with fallbacks), update the
  chart when `<html>`'s `dark` class changes, and turn the built-in legend off in favour of an
  HTML legend above the chart (small square swatch, label, value).
- Format numbers for people: thousands separators, units, `-$5M` not `$-5M`, percentages to at
  most one decimal. Start bar axes at zero.
- Label the axes or the units once. A title is usually unnecessary: the `title` on the
  `::orca-visual` line names the visual.

## Dashboards

- A row of 2 to 4 metric tiles first (label 12px `--muted-foreground`, value 22px weight 500,
  optional change in `--chart-*` or `--destructive`), then one or two charts. Tiles use
  `background:var(--muted)`, no border.
- Filters (date range, segment) are page JavaScript: re-draw locally, no message.
- Drill-downs that need you ("Break down Q3 by region") go through `sendPrompt` with the current
  filter in the text.

## Tables

- Short tables belong in your reply as Markdown. Use a page table only when it is interactive
  (sort, filter, expand rows) or has more columns than Markdown handles well.
- Right-align numbers, use tabular figures (`font-variant-numeric:tabular-nums`), keep the header
  visible, and allow horizontal scroll inside a wrapper on narrow screens
  (`overflow-x:auto`) rather than squeezing columns.
