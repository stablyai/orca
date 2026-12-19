import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { applyWindowLayoutCommand } from '../layout/runtime-layout-apply'

/** Headless host shutdown: persist live agent resume records for local panes before final store flush. */
export async function persistLocalQuitResumeRecords(
  runtime: {
    quitResumeRecordsFor(session: WorkspaceSessionState): SleepingAgentSessionRecord[]
    inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T>
  },
  store: RuntimeStore | undefined
): Promise<void> {
  if (!store?.getWorkspaceSession) {
    return
  }
  await runtime.inResumeRecordOrder(async () => {
    const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    if (!session) {
      return
    }
    const records = runtime.quitResumeRecordsFor(session)
    if (records.length === 0) {
      return
    }
    const byWorkspace = new Map<string, { tabId: string; records: SleepingAgentSessionRecord[] }>()
    for (const record of records) {
      const tabId = record.tabId ?? parsePaneKey(record.paneKey)?.tabId
      if (!tabId) {
        continue
      }
      const group = byWorkspace.get(record.worktreeId)
      if (group) {
        group.records.push(record)
      } else {
        // The first tab routes the command. All captured panes belong to the local partition.
        byWorkspace.set(record.worktreeId, { tabId, records: [record] })
      }
    }
    // Queue together for durable group commit. Even on failure, drain every write before teardown.
    const results = await Promise.allSettled(
      Array.from(byWorkspace, ([workspace, group]) =>
        applyWindowLayoutCommand(store, () => [LOCAL_EXECUTION_HOST_ID], {
          type: 'sleep',
          workspace,
          tabId: group.tabId,
          paneKeys: group.records.map((record) => record.paneKey),
          records: group.records,
          recordOnly: true
        })
      )
    )
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  })
}
