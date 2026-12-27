import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { repeatsSleptReport } from '#shared/workspace-layout/commands/workspace-layout-process-commands'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  sameJson,
  sameJsonExcluding
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutContext
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { BatchableDurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import type { SessionSnapshotOperations } from '../../loading-store/workspace-sessions/session-snapshot-operations'

const LIVE_STATUS_ONLY_FIELDS: ReadonlySet<string> = new Set([
  'state',
  'interrupted',
  'mainAgent',
  'prompt',
  'lastAssistantMessage',
  'terminalTitle',
  'updatedAt',
  'capturedAt'
])

/** Ignore identical live status copies and edit status-only updates on the normal timed save; return null to fall through to save-first. */
export function tryLiveStatusEdit(
  hostIds: readonly WorkspaceSessionPartitionId[],
  command: LayoutCommand,
  isClosed: boolean,
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState,
  editSession: SessionSnapshotOperations['editSleepingAgentSession'],
  isBindingLive: LayoutContext['isBindingLive']
): BatchableDurableProfileStateMutation<LayoutApplyOutcome> | null {
  if (
    command.type !== 'sleep' ||
    command.recordOnly !== true ||
    command.records.length !== 1 ||
    isClosed
  ) {
    return null
  }
  const record = command.records[0]!
  const parsed =
    record.origin === 'live' &&
    command.paneKeys?.length === 1 &&
    command.paneKeys[0] === record.paneKey
      ? parsePaneKey(record.paneKey)
      : null
  if (!parsed) {
    return null
  }
  const toEdit: WorkspaceSessionPartitionId[] = []
  for (const hostId of hostIds) {
    const session = getSession(hostId)
    const saved = session.sleepingAgentSessionsByPaneKey?.[record.paneKey]
    const layout = session.terminalLayoutsByTabId?.[parsed.tabId]
    const inLayout =
      session.tabsByWorktree?.[command.workspace]?.some((tab) => tab.id === parsed.tabId) ===
        true && layoutContainsLeafId(layout?.root ?? null, parsed.leafId)
    if (!inLayout) {
      return null
    }
    if (repeatsSleptReport(saved, layout?.ptyIdsByLeafId?.[parsed.leafId], record, isBindingLive)) {
      continue
    }
    if (saved?.origin !== 'live') {
      return null
    }
    if (sameJson(saved, record)) {
      continue
    }
    if (!sameJsonExcluding(saved, record, LIVE_STATUS_ONLY_FIELDS)) {
      return null
    }
    toEdit.push(hostId)
  }
  const value: LayoutApplyOutcome = { ok: true, result: { slept: [record.paneKey] } }
  if (toEdit.length === 0) {
    return { value, persist: false }
  }
  const undos = toEdit
    .map((hostId) => editSession(record.paneKey, () => record, hostId))
    .filter((undo): undo is () => void => undo !== null)
  return {
    value,
    persist: false,
    ...(undos.length > 0
      ? {
          rollback: () => {
            for (let i = undos.length - 1; i >= 0; i--) {
              undos[i]!()
            }
          }
        }
      : {})
  }
}
