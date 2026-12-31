import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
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

/** The window can still hold a chat tab its host no longer lists. The chat is closed by its session then. */
async function closeUnlistedChat(chat: string, host: ExecutionHostId): Promise<boolean> {
  const target = structuredAgentSessionTargetForHost(host)
  if (!target) {
    return false
  }
  const result = await callRuntimeRpc(
    target,
    'agentSession.close',
    { sessionId: chat },
    { timeoutMs: 15000 }
  )
  return result?.ok === true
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
  const turn = () => useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.turnStartedAt
  const startedAt = turn()
  // Nothing is left to close or open once the worktree and its tab are both gone.
  const rowOnly =
    !(chat && host === LOCAL_EXECUTION_HOST_ID) &&
    !threadSurface(paneKey, record) &&
    worktreeCatalogConfirmsAbsence(useAppStore.getState(), workspace, host)
  const plan = rowOnly ? null : await prepareThreadClose(thread, record)
  return {
    rowOnly,
    async close() {
      if (stale() || turn() !== startedAt) {
        return 'changed'
      }
      const closed =
        !plan ||
        (await plan
          .close(() => {
            if (stale()) {
              throw new Error('Worker owner changed before close')
            }
            plan.check()
          })
          .catch((error: unknown) => {
            if (!chat || stale() || !hasRuntimeRpcErrorCode(error, 'tab_not_found')) {
              throw error
            }
            return closeUnlistedChat(chat, host)
          }))
      if (!closed || stale()) {
        return 'failed'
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
