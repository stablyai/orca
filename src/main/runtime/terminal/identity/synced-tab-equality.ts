import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

function sameLayoutNode(a: RuntimeSyncedTab['layout'], b: RuntimeSyncedTab['layout']): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.type !== b.type) {
    return false
  }
  if (a.type === 'leaf' && b.type === 'leaf') {
    return a.leafId === b.leafId
  }
  if (a.type === 'split' && b.type === 'split') {
    return (
      a.direction === b.direction &&
      a.ratio === b.ratio &&
      sameLayoutNode(a.first, b.first) &&
      sameLayoutNode(a.second, b.second)
    )
  }
  return false
}

function sameSyncedTab(a: Readonly<RuntimeSyncedTab>, b: RuntimeSyncedTab): boolean {
  return (
    a.tabId === b.tabId &&
    a.worktreeId === b.worktreeId &&
    a.title === b.title &&
    a.activeLeafId === b.activeLeafId &&
    sameLayoutNode(a.layout, b.layout)
  )
}

/** Reuses unchanged tab entries and returns null when the entire tab map is unchanged. */
export function buildReplacedSyncedTabs(
  current: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>,
  inputs: readonly RuntimeSyncedTab[]
): Map<string, Readonly<RuntimeSyncedTab>> | null {
  if (inputs.length === current.size) {
    let unchanged = true
    let index = 0
    for (const [tabId, existing] of current) {
      const incoming = inputs[index++]
      if (!incoming || incoming.tabId !== tabId || !sameSyncedTab(existing, incoming)) {
        unchanged = false
        break
      }
    }
    if (unchanged) {
      return null
    }
  }
  const next = new Map<string, Readonly<RuntimeSyncedTab>>()
  for (const tab of inputs) {
    const existing = current.get(tab.tabId)
    next.set(tab.tabId, existing && sameSyncedTab(existing, tab) ? existing : structuredClone(tab))
  }
  return next
}
