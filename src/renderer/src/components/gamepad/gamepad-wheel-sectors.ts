const FOUR_SECTORS = [0, 1, 2, 3]
// The first four keep their directions when a fifth command splits the wheel.
const EIGHT_SECTORS = [0, 4, 1, 5, 2, 6, 3, 7]
/** How far past its edge, in sectors, the stick must go before the choice moves on. */
const EDGE_HOLD = 0.2

export const WHEEL_CAPACITY = EIGHT_SECTORS.length

/** Command index of each sector, clockwise from straight up; an index past the last command is an empty sector. */
export function wheelSectors(commandCount: number): readonly number[] {
  return commandCount > FOUR_SECTORS.length ? EIGHT_SECTORS : FOUR_SECTORS
}

/** The command a stick direction points at, or null for an empty sector. `current` keeps its choice near an edge. */
export function wheelCommandAt(
  x: number,
  y: number,
  commandCount: number,
  current: number | null
): number | null {
  const sectors = wheelSectors(commandCount)
  const position = ((Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1) * sectors.length
  if (current !== null) {
    const distance = Math.abs(position - sectors.indexOf(current))
    if (Math.min(distance, sectors.length - distance) < 0.5 + EDGE_HOLD) {
      return current
    }
  }
  const command = sectors[Math.round(position) % sectors.length]
  return command < commandCount ? command : null
}
