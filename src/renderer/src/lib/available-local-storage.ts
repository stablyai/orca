export function availableLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    // Site storage restrictions can throw on the getter itself, before the first render.
    return null
  }
}
