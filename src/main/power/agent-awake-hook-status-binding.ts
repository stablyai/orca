import { isLocalHookConnectionId } from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isAgentExecuting } from '../../shared/agent-status/lifecycle/agent-works-behind-question'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import type { AgentAwakeService } from './agent-awake-service'

type HookStatusSource = Pick<
  AgentHookServer,
  'getStatusSnapshotForPane' | 'subscribeStatusFreshness' | 'subscribeStatusRowMutations'
>

/** Feeds the keep-awake lease from the hook server's rows. */
export function bindAgentAwakeToHookStatus(
  source: HookStatusSource,
  awake: Pick<AgentAwakeService, 'observeStatusFreshness' | 'updateStatus'>
): () => void {
  const liveRow = (paneKey: string) =>
    source.getStatusSnapshotForPane(paneKey).find((row) => !row.providerSessionOnly)
  const unsubscribeMutations = source.subscribeStatusRowMutations(({ before, after }) => {
    for (const paneKey of new Set([before?.paneKey, after?.paneKey])) {
      if (!paneKey) {
        continue
      }
      const row = liveRow(paneKey)
      awake.updateStatus(
        paneKey,
        row
          ? {
              paneKey,
              state: isAgentExecuting(row) ? 'working' : row.state,
              receivedAt: row.receivedAt,
              observedInCurrentRuntime:
                row.isReplay !== true && row.restoredUnconfirmed !== true && !row.paneSleep,
              ...(row.structuredHost === 'owned' ? { untilReleased: true as const } : {}),
              ...(row.workingMode === 'monitoring' ? { monitoring: true } : {}),
              ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
              ...(!isLocalHookConnectionId(row.connectionId) ? { isRemoteHost: true } : {})
            }
          : undefined
      )
    }
  })
  const unsubscribeFreshness = source.subscribeStatusFreshness((status) => {
    const row = liveRow(status.paneKey)
    awake.observeStatusFreshness({
      ...status,
      ...(row && isAgentExecuting(row) ? { state: 'working' as const } : {}),
      ...(row?.workingMode === 'monitoring' ? { monitoring: true } : {}),
      ...(row?.worktreeId ? { worktreeId: row.worktreeId } : {}),
      ...(row && !isLocalHookConnectionId(row.connectionId) ? { isRemoteHost: true } : {})
    })
  })
  return () => {
    unsubscribeMutations()
    unsubscribeFreshness()
  }
}
