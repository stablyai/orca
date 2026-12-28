import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

// Warm session streams and mounted terminals can outlive the selection independently.
const holds = new Map<string, Set<symbol>>()

export function holdPairedTeammateView(view: string | null): (() => void) | undefined {
  if (!isPersonWorkspaceKey(view) || typeof window === 'undefined') {
    return
  }
  const release = window.api?.runtimeEnvironments?.releaseTeammateView
  if (!release) {
    return
  }
  const owners = holds.get(view) ?? new Set<symbol>()
  const owner = Symbol()
  owners.add(owner)
  holds.set(view, owners)
  return () => {
    if (owners.delete(owner) && owners.size === 0) {
      holds.delete(view)
      release(view)
    }
  }
}
