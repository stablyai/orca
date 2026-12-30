import { removePaneKeys } from '@/store/slices/agent-status/pane-authority/agent-status-pane-keyed-records'
import { omitUnverifiedPtyLossTabIds } from '@/store/terminals/pty/terminal-unverified-pty-loss'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { intentionallyClosedHostTabIds } from '../../hosted-terminals/recovery/surfaces/web-session-terminal-orphan-recovery-surface-index'
import type { WebSessionTabsSyncState } from '../state'
import { isMirroredTerminalSurfaceId } from '../tab-projection/terminal-surfaces'

type SessionRecords = Pick<
  WebSessionTabsSyncState,
  'sleepingAgentSessionsByPaneKey' | 'unverifiedPtyLossTabIds'
>

/** Saved sessions of tabs the host closed on purpose, including any an earlier exit already retired.
 *  Another workspace can save one under the same tab id, so only this frame's workspace counts. */
function endedMirrorSessions(
  { sleepingAgentSessionsByPaneKey }: SessionRecords,
  snapshot: RuntimeMobileSessionTabsResult
): { paneKey: string; tabId: string }[] {
  const closed = new Set(
    [...intentionallyClosedHostTabIds(snapshot)].map(toWebTerminalSurfaceTabId)
  )
  if (closed.size === 0) {
    return []
  }
  return Object.entries(sleepingAgentSessionsByPaneKey ?? {}).flatMap(([paneKey, record]) => {
    if (!record.worktreeId || !worktreeIdsEqual(record.worktreeId, snapshot.worktree)) {
      return []
    }
    const tabId = [record.tabId, parsePaneKey(paneKey)?.tabId].find((id) => id && closed.has(id))
    return tabId ? [{ paneKey, tabId }] : []
  })
}

export function endedMirrorTabIds(
  state: SessionRecords,
  snapshot: RuntimeMobileSessionTabsResult
): string[] {
  return [...new Set(endedMirrorSessions(state, snapshot).map(({ tabId }) => tabId))]
}

/** closeTab's host-loss and saved-session cleanup for closed mirrors: retiring one clears its
 *  marker, only an intentional close ends its saved sessions. */
export function buildClosedMirrorSessionRecordsPatch(
  state: SessionRecords,
  /** It may already have dropped or rewritten saved sessions. */
  agentStatusPatch: SessionRecords | null,
  nextTabsByWorktree: AppState['tabsByWorktree'],
  snapshot: RuntimeMobileSessionTabsResult,
  retiredTabIds: readonly string[],
  /** A tab id other owners share: only these panes of it are this host's. */
  scopedPaneKeysByTabId: ReadonlyMap<string, ReadonlySet<string>>
): SessionRecords | null {
  const isHeld = (tabId: string): boolean =>
    Object.values(nextTabsByWorktree).some((tabs) => tabs?.some((tab) => tab.id === tabId))
  const isHeldInWorktree = (tabId: string): boolean =>
    Object.entries(nextTabsByWorktree).some(
      ([worktreeId, tabs]) =>
        worktreeIdsEqual(worktreeId, snapshot.worktree) && tabs?.some((tab) => tab.id === tabId)
    )
  const { unverifiedPtyLossTabIds } = state
  const sleepingAgentSessionsByPaneKey =
    agentStatusPatch?.sleepingAgentSessionsByPaneKey ?? state.sleepingAgentSessionsByPaneKey
  const patch: SessionRecords = {}
  if (sleepingAgentSessionsByPaneKey) {
    const ended = endedMirrorSessions({ sleepingAgentSessionsByPaneKey }, snapshot).filter(
      ({ paneKey, tabId }) =>
        !isHeldInWorktree(tabId) && (scopedPaneKeysByTabId.get(tabId)?.has(paneKey) ?? true)
    )
    const next = removePaneKeys(
      sleepingAgentSessionsByPaneKey,
      new Set(ended.map(({ paneKey }) => paneKey))
    )
    if (next !== sleepingAgentSessionsByPaneKey) {
      patch.sleepingAgentSessionsByPaneKey = next
    }
  }
  const gone = retiredTabIds.filter((tabId) => isMirroredTerminalSurfaceId(tabId) && !isHeld(tabId))
  if (unverifiedPtyLossTabIds && gone.length > 0) {
    const next = omitUnverifiedPtyLossTabIds(unverifiedPtyLossTabIds, gone)
    if (next !== unverifiedPtyLossTabIds) {
      patch.unverifiedPtyLossTabIds = next
    }
  }
  return Object.keys(patch).length > 0 ? patch : null
}
