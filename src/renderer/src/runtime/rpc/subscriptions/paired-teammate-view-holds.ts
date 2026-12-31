// Warm session streams and mounted terminals can outlive the selection independently.
const holds = new Map<string, Set<symbol>>()

export function selectPairedTeammateView(view: string): (() => void) | undefined {
  if (!window.api.runtimeEnvironments.releaseTeammateView) {
    return
  }
  if (!holds.has(view)) {
    holds.set(view, new Set())
  }
  return holdPairedTeammateView(view)
}

export function holdPairedTeammateView(view: string): (() => void) | undefined {
  const owners = holds.get(view)
  if (!owners) {
    return
  }
  const owner = Symbol()
  owners.add(owner)
  return () => {
    if (owners.delete(owner) && owners.size === 0) {
      holds.delete(view)
      window.api.runtimeEnvironments.releaseTeammateView?.(view)
    }
  }
}
