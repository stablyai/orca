type Drawn = { getBoundingClientRect: () => { top: number; bottom: number } }

/**
 * The room above and under `element` inside `carrier`, which it moves with. WebKit answers for this
 * very moment, so while the carrier moves, two reads in a row can be a step apart.
 */
export function roomAround(element: Drawn, carrier: Drawn): { above: number; under: number } {
  let before = carrier.getBoundingClientRect()
  for (let tries = 3; ; tries--) {
    const { top, bottom } = element.getBoundingClientRect()
    const after = carrier.getBoundingClientRect()
    if (after.top === before.top || tries === 1) {
      return { above: top - after.top, under: after.bottom - bottom }
    }
    before = after
  }
}
