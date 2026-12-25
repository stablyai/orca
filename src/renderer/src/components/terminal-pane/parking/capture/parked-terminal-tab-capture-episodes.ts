import { useAppStore } from '../../../../store/index'
import type { OrdinaryParkCaptureEpisodes } from './ordinary-park-capture-episodes'

/** Capture remote panes before each park: host capability does not prove retained bytes, and unavailable is not empty. Returns the tabs that may unmount now; mutates the caller-owned episode ledger (docs/agents-md-refs/ssh-execution-boundary.md). */
export function captureNewlyParkedTerminalTabs(args: {
  worktreeId: string
  parkableTabIds: ReadonlySet<string>
  committedTabIds: ReadonlySet<string>
  capturedTabIds: Set<string>
  captures: OrdinaryParkCaptureEpisodes
}): ReadonlySet<string> {
  const { worktreeId, parkableTabIds, committedTabIds, capturedTabIds, captures } = args
  captures.retain(parkableTabIds)
  for (const tabId of Array.from(capturedTabIds)) {
    if (!parkableTabIds.has(tabId)) {
      capturedTabIds.delete(tabId)
    }
  }
  if (capturedTabIds.size === parkableTabIds.size) {
    return parkableTabIds
  }
  // On unhydrated catalogs, over-capture remote candidates; skipping risks no surviving copy (opposite default to worktree-runtime-owner.ts).
  const repos = useAppStore.getState().repos ?? []
  const parkedTabIds = new Set(parkableTabIds)
  for (const tabId of parkableTabIds) {
    if (capturedTabIds.has(tabId)) {
      continue
    }
    // Capture one tab so incomplete coverage leaves just that tab unmarked for retry.
    const coverage = captures.advance({ key: tabId, worktreeId, tabIds: [tabId], repos })
    if (coverage === 'complete') {
      capturedTabIds.add(tabId)
    } else if (coverage === 'pending' && !committedTabIds.has(tabId)) {
      parkedTabIds.delete(tabId)
    }
  }
  return parkedTabIds
}
