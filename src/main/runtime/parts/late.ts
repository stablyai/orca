import type { RuntimeParts } from './runtime-part-list'

/** A part built after the one that names it, limited to the members that one calls. Never call it while building. */
export type Late<Part, Member extends keyof Part> = () => Pick<Part, Member>

/** The parts no earlier one calls back into. */
type NeverLate =
  | 'mainSurfaces'
  | 'window'
  | 'host'
  | 'orchestration'
  | 'budgetCoverage'
  | 'catalog'
  | 'phoneAlerts'
  | 'tabClose'
  | 'overview'
  | 'hostMoves'
  | 'ending'

/** Every part that an earlier one calls back into. */
export type LateParts = {
  [Name in Exclude<keyof RuntimeParts, NeverLate>]: () => RuntimeParts[Name]
}
