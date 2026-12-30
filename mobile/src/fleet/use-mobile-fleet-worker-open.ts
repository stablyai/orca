import { useCallback } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { openBotItemWorker } from '../bots/items/bot-item-worker-open'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useOptionalRpcClientContext } from '../transport/connection/rpc-client-context-contract'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type {
  FleetHost,
  FleetHostWorker
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** Opens a fleet worker on the phone: the coordinator finds it by its Dispatch (its chat, or its
 *  terminal reopened), and a worker on a paired server opens through that server. */
export function useMobileFleetWorkerOpen(
  hostId: string,
  client: RpcClient | null,
  showToast: (message: string) => void
) {
  const openMobileSession = useOpenMobileSession()
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const clients = useOptionalRpcClientContext()
  return useCallback(
    (host: Pick<FleetHost, 'environmentId'>, worker: FleetHostWorker) => {
      const executionHost =
        host.environmentId === LOCAL_EXECUTION_HOST_ID
          ? null
          : toRuntimeExecutionHostId(host.environmentId)
      openBotItemWorker(
        {
          key: worker.dispatchId,
          title: worker.title ?? t('bots.chats.untitledWorker', 'Worker'),
          state: 'running',
          startedAt: worker.startedAt ? Date.parse(worker.startedAt) : 0,
          dispatchId: worker.dispatchId
        },
        {
          client,
          hostId,
          ...(executionHost ? { executionHost } : {}),
          getAllClients: clients?.getAllClients,
          loaded: [],
          current: () => true,
          showToast,
          // A group member's Dispatch opens its room, on the server the worker runs on.
          room: ({ groupId, threadId }) =>
            router.push(botGroupRouteHref(hostId, groupId, executionHost ?? undefined, threadId)),
          open: (found) => {
            if (!found.worktreeId) {
              return
            }
            openMobileSession({
              hostId,
              worktreeId: found.worktreeId,
              ...(found.paneKey ? { paneKey: found.paneKey } : {}),
              ...(executionHost ? { executionHost } : {})
            })
          }
        }
      )
    },
    [client, clients, hostId, openMobileSession, router, showToast, t]
  )
}
