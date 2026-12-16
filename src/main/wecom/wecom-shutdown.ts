// A connector switch may have detached the service before quit begins.
const stores = new Set<() => Promise<void>>()

export function trackWeComState(close: () => Promise<void>): () => void {
  stores.add(close)
  return () => stores.delete(close)
}

export async function flushWeComOnQuit(): Promise<void> {
  await Promise.all([...stores].map((close) => close()))
}
