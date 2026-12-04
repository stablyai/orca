export type CensusCollection =
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | readonly unknown[]
  | Readonly<Record<string, unknown>>

const borrowed = new WeakSet<CensusCollection>()

/**
 * Marks a collection whose values another store slice owns, so the memory census reports only the
 * collection's own table. An index over a sibling slice's rows would otherwise report them twice.
 */
export function markCensusBorrowedValues<T extends CensusCollection>(collection: T): T {
  borrowed.add(collection)
  return collection
}

export function holdsCensusBorrowedValues(collection: CensusCollection): boolean {
  return borrowed.has(collection)
}
