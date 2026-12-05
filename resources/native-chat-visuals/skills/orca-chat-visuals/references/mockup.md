# UI mockups

For "what would this screen look like", layout proposals, component states and flows.

## Frame it

- A full-width mockup (settings page, dashboard) can fill the visual directly.
- A contained one (a phone screen, a dialog, a card, a menu) sits on a stage:
  `background:var(--muted)`, `border-radius:var(--radius)`, padding 16 to 24px, with the mockup
  centred on it. A phone screen is 375 by about 700, scaled down with CSS when narrower.
- Overlays (dialogs, sheets, popovers) are drawn in normal flow on that stage, never with
  `position:fixed`: the frame fits your content and fixed elements don't count.

## Colours and type

- Mocking Orca's own UI or a neutral product: use the theme variables, so it matches the chat in
  light and dark.
- Mocking a product with its own brand: put its palette in local variables scoped to the mockup's
  root (`.mock{--brand:#635bff}`), not on `:root`, and give the mockup its own background so the
  brand colours stay readable in both themes.
- Real-looking content (names, numbers, dates), not lorem ipsum. Include the hard cases the design
  must survive: a long name, an empty state, an error.

## Showing states and variants

- Several states side by side (default, hover, empty, error) each with a 12px caption; or a
  segmented control that switches the mockup between states in the page's own JavaScript.
- Make the mockup's own controls behave (tabs switch, toggles toggle, a menu opens) when that
  shows the design better; nothing in a mockup sends real data anywhere.
- To let the user pick a direction, add buttons under the variants that call
  `sendPrompt('Go with variant B: the compact list')`.
