import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { hashKey, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useClientState } from '../../query/host-mutation'
import type { HostQueryTarget } from '../../query/host-query-key'
import { isLostWriteText, isOfflineRefusal, useRefusalExpiry } from '../../query/offline-refusal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { StagingQueue, stagingFailureLead } from './staging-queue'
import { stagingMove, type StageableFile, type StagingSide } from './staging-moves'

const queues = new WeakMap<QueryClient, Map<string, StagingQueue>>()

// Changes and Review share one queue per workspace, so each shows what the other staged.
function stagingQueueFor(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget
): StagingQueue {
  const known = queues.get(queryClient) ?? new Map<string, StagingQueue>()
  queues.set(queryClient, known)
  const key = hashKey([hostId, target])
  const queue = known.get(key) ?? new StagingQueue(queryClient, hostId, target)
  known.set(key, queue)
  return queue
}

export function useStagingQueue(hostId: string, client: RpcClient | null, worktreeId: string) {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const queue = useMemo(
    () => stagingQueueFor(queryClient, hostId, { exec, worktree: worktreeId }),
    [exec, hostId, queryClient, worktreeId]
  )
  const { moves, failure } = useSyncExternalStore(queue.subscribe, queue.read, queue.read)
  // Once the computer is back, the rows show what did land.
  const linkFailed =
    failure !== null && (isOfflineRefusal(failure.reason) || isLostWriteText(failure.reason))
  useRefusalExpiry(linkFailed, useClientState(client) === 'connected', queue.clearFailure)
  const move = useCallback(
    (files: readonly StageableFile[], to: StagingSide, branch: string | undefined) => {
      if (files.length === 0) {
        return
      }
      triggerSelection()
      queue.add(
        client,
        files.map((file) => stagingMove(file, to, branch))
      )
    },
    [client, queue]
  )
  const failureLead = failure && !linkFailed ? stagingFailureLead(failure, t) : null
  return {
    moves,
    failure,
    failureLead,
    /** The lead, then Git's own words. */
    failureText: [failureLead, failure?.reason].filter(Boolean).join('\n') || null,
    move,
    settled: queue.settled,
    clearFailure: queue.clearFailure
  }
}

export type StagingQueueHandle = ReturnType<typeof useStagingQueue>
