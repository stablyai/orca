# Diagrams

For flowcharts, architecture and component maps, request sequences, state machines, data
pipelines, timelines and "how do these parts connect".

## Pick the form from the question

- "What happens, in what order?" → flowchart or sequence (top to bottom, or left to right).
- "What talks to what?" → boxes and arrows, grouped by layer or boundary.
- "What states can it be in?" → state machine with labelled transitions.
- "When did things happen?" → timeline.
- "What is inside what?" → nested boxes.

## Build it in SVG

- One `<svg viewBox="0 0 W H" width="100%">` with H fitted to the content (the lowest element plus
  about 24). Keep everything inside the viewBox; nothing at negative coordinates, and measure text
  that ends at `text-anchor="end"`.
- The SVG scales to the reply's width, down to about 330px on a phone, and its text scales with it:
  13-unit labels in a 680-wide viewBox shrink to about 6px there. Keep W at 400 or less and lay
  the diagram out top to bottom so labels stay at least 11px on a phone; use a wider viewBox only
  for a diagram that can't be read as a column, and then make its labels 18 units or more.
- Text never wraps in SVG. Size each box from its label: about 7.5px per character at 13px plus
  24px of padding. If a label won't fit, shorten it; break deliberate lines with `<tspan x dy>`.
- Labels at 13px, secondary notes at 12px in `--muted-foreground`. Box titles at weight 500.
- At most four or five boxes per row and about a dozen in total. Bigger systems: an overview
  diagram now, and a click that asks you for the detail of one part (`sendPrompt`).
- Boxes: `fill` `--card`, `stroke` `--border`, `rx` 6. Arrows: `stroke` `--muted-foreground`,
  `fill="none"`, with a marker whose path uses `fill="context-stroke"`. Leave 16px or more
  between boxes so arrows and their labels have room, and route arrows around boxes, never
  through them.
- Colour carries meaning only: one or two highlight colours from `--chart-1`..`--chart-5` (for
  example "new" vs "existing"), with a one-line legend. Everything else stays neutral.
- Use `currentColor` and CSS classes for fills and strokes so the theme variables apply:
  `.box{fill:var(--card,#fff);stroke:var(--border,#e5e5e5)}`.

## Making it explorable

- Hover and focus can highlight a node and its edges; the same must work by tapping and by
  keyboard (`tabindex="0"`, `role="button"`, `aria-label` on clickable nodes).
- A click on a node may show its details in a panel under the diagram (in-page), or ask you about
  it with `sendPrompt('Explain how the token refresher retries')` when it needs your knowledge.
- Step-through diagrams (a request travelling through the system) follow `interactive.md`.
