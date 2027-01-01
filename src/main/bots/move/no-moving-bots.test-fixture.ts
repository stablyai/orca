/** The departures of a stand-in whose bots all stay. */
export const NO_MOVING_BOTS = {
  leaving: (): ReadonlySet<string> => new Set(),
  decided: (): undefined => undefined
}

export const SWITCHED_ON_RECORDS = {
  departures: NO_MOVING_BOTS,
  assertEnabled: () => {},
  enabled: () => true
}
