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
    const byWorkspaceAndTab = new Map<
      string,
      { workspace: string; tabId: string; records: SleepingAgentSessionRecord[] }
    >()
    for (const record of records) {
      const tabId = record.tabId ?? parsePaneKey(record.paneKey)?.tabId
      if (!tabId) {
        continue
      }
      const key = `${record.worktreeId}\0${tabId}`
      const group = byWorkspaceAndTab.get(key)
      if (group) {
        group.records.push(record)
      } else {
        byWorkspaceAndTab.set(key, { workspace: record.worktreeId, tabId, records: [record] })
      }
    }
    for (const { workspace, tabId, records: tabRecords } of byWorkspaceAndTab.values()) {
      await applyWindowLayoutCommand(store, () => [LOCAL_EXECUTION_HOST_ID], {
        type: 'sleep',
        workspace,
        tabId,
        paneKeys: tabRecords.map((record) => record.paneKey),
        records: tabRecords,
        recordOnly: true
      })
    }
  })
}
