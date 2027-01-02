import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { prepareThreadClose } from './close-thread'
import { createThreadOwnerChangeCheck } from './start-thread'
import { describe, type SavedThread, type SidebarThread } from './thread-record'
import { threadSurface } from './thread-surface'

/** Two hosts can list the same worktree ID; the row's own status says which one runs it. */
function runsElsewhere({ paneKey, tab }: SidebarThread, { chat, host, workspace }: SavedThread) {
  const state = useAppStore.getState()
  const entry = state.agentStatusByPaneKey.get(paneKey)
  const tabs = state.unifiedTabsByWorktree[workspace]
  const owner =
    entry &&
    resolveActivityExecutionHostId(tab.id, entry, tab.ptyId, tabs && activityTabHostsOf(tabs))
  // A paired host's chat without a tab can also report as local.
  return owner !== undefined && owner !== host && !(chat && owner === LOCAL_EXECUTION_HOST_ID)
}

/** Closes a worker listed only because it needs an answer, which history has no record of. */
export async function prepareUnsavedWorkerClose(thread: SidebarThread): Promise<{
  rowOnly: boolean
  close: () => Promise<'closed' | 'failed' | 'changed'>
}> {
  const { paneKey } = thread
  const record = describe(thread, undefined)
  if (!record || runsElsewhere(thread, record)) {
    throw new Error('Unknown worker owner')
  }
  const { chat, host, workspace } = record
  const stale = createThreadOwnerChangeCheck(host)
  const turn = () => {
    const entry = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    return entry?.turnStartedAt ?? entry?.stateStartedAt
  }
  const startedAt = turn()
  const changed = () => stale() || turn() !== startedAt || runsElsewhere(thread, record)
  // Nothing is left to close or open once the worktree and its tab are both gone.
  const rowOnly =
    !(chat && host === LOCAL_EXECUTION_HOST_ID) &&
    !threadSurface(paneKey, record) &&
    worktreeCatalogConfirmsAbsence(useAppStore.getState(), workspace, host)
  const plan = rowOnly ? null : await prepareThreadClose(thread, record, 'unsaved-worker')
  return {
    rowOnly,
    async close() {
      if (changed()) {
        return 'changed'
      }
      if (plan) {
        const closed = await plan.close(() => {
          if (changed()) {
            throw new Error('Worker changed before close')
          }
          if (!chat) {
            plan.check()
          }
        })
        if (!closed || stale()) {
          return 'failed'
        }
        if (turn() === undefined) {
          return 'closed'
        }
        if (changed()) {
          return 'changed'
        }
      }
      // Closing a tab the window already lost clears no row. A chat keeps its read marks for reopening.
      if (chat) {
        appStoreActions.removeAgentStatus(paneKey)
      } else {
        appStoreActions.dropAgentStatus(paneKey, { paneRemoved: true })
      }
      return 'closed'
    }
  }
}
