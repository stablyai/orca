type HashCollection = ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>

const borrowed = new WeakSet<HashCollection>()

/**
 * Marks a Map or Set whose values another store slice owns, so the memory census reports only its
 * own table. An index over a sibling slice's rows would otherwise report them twice.
 */
export function markCensusBorrowedValues<T extends HashCollection>(collection: T): T {
  borrowed.add(collection)
  return collection
}

export function holdsCensusBorrowedValues(collection: HashCollection): boolean {
  return borrowed.has(collection)
}
