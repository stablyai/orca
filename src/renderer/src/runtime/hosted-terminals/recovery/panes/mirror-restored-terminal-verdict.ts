import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'

export type MirrorRestoredTerminalVerdict =
  | 'present'
  | 'leaf-gone'
  | 'retired'
  | 'absent'
  | 'unknown'

// Unpublished placeholders and synthesized version-0 frames never prove absence.
function affirmsContents(snapshot: RuntimeMobileSessionTabsResult): boolean {
  return hostSnapshotAffirmsWorktreeContents(snapshot) && snapshot.snapshotVersion >= 1
}

/** `snapshot` must be a fresh host read fenced after in-flight inventories; only `retired`/`absent` may drop the tab and only `leaf-gone` may end one restored pane. */
export function classifyMirrorRestoredTerminal(
  snapshot: RuntimeMobileSessionTabsResult,
  hostTabId: string,
  restoredLeafId?: string
): MirrorRestoredTerminalVerdict {
  if (!Array.isArray(snapshot.tabs)) {
    return 'unknown'
  }
  const surfaces = snapshot.tabs.filter(
    (tab) => tab.type === 'terminal' && (tab.parentTabId === hostTabId || tab.id === hostTabId)
  )
  if (surfaces.length > 0) {
    const leafListed =
      !restoredLeafId ||
      surfaces.some((surface) => surface.type === 'terminal' && surface.leafId === restoredLeafId)
    return leafListed || !affirmsContents(snapshot) ? 'present' : 'leaf-gone'
  }
  if (!affirmsContents(snapshot)) {
    return 'unknown'
  }
  if (snapshot.retiredTerminalSurfaces?.some((proof) => proof.parentTabId === hostTabId)) {
    return 'retired'
  }
  return 'absent'
}
