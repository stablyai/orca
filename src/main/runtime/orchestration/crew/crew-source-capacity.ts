/** Stores the value and drops the oldest entries over the capacity. */
export function keepWithinCapacity<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  capacity: () => number
): T {
  cache.set(key, value)
  while (cache.size > capacity()) {
    cache.delete(cache.keys().next().value!)
  }
  return value
}
