import type { BotChatTreeWorker } from '../../../src/shared/bots/bot-chat-tree'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { createBotItemsPageGuard } from '../bots/items/bot-items-page-host'
import { openBotItemWorker } from '../bots/items/bot-item-worker-open'
import type { BotChatTreeActions } from '../bots/chat-tree/MobileBotChatTree'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileSessionRouteParams } from './mobile-session-route'
import type {
  MobilePairedRedirectContext,
  MobileResolvedSessionHost
} from './native-chat/agent-session/mobile-paired-server-redirect'

type SessionBotItemWorkerContext = {
  client: RpcClient | null
  hostId: string | null | undefined
  executionHost: ExecutionHostId | undefined
  openMobileSession: (params: MobileSessionRouteParams) => void
  pageKey: string
  getAllClients: MobilePairedRedirectContext['getAllClients']
  showToast: (message: string) => void
}

// Another workspace opens over the page, so Back returns to it.
export function createSessionBotItemWorkerOpener(
  read: () => SessionBotItemWorkerContext,
  isMounted: () => boolean,
  openRoom: Parameters<typeof openBotItemWorker>[1]['room']
): BotChatTreeActions['openWorker'] {
  return (worker, resolvedHost?: MobileResolvedSessionHost) => {
    const cur = read()
    const openResolved = (target: BotChatTreeWorker, resolved?: MobileResolvedSessionHost) => {
      const now = read()
      if (!target.worktreeId || !now.hostId) {
        return
      }
      const workerHost = resolved ? null : parseExecutionHostId(target.hostId)
      const executionHost = resolved
        ? resolved.executionHost
        : workerHost?.kind === 'runtime' &&
            (now.executionHost ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
          ? workerHost.id
          : now.executionHost
      now.openMobileSession({
        hostId: resolved?.hostId ?? now.hostId,
        worktreeId: target.worktreeId,
        ...(target.paneKey ? { paneKey: target.paneKey } : {}),
        ...(executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID ? { executionHost } : {})
      })
    }
    if (resolvedHost && worker.worktreeId) {
      openResolved(worker, resolvedHost)
      return
    }
    const openPageKey = cur.pageKey
    openBotItemWorker(worker, {
      client: cur.client,
      loaded: [],
      open: openResolved,
      room: openRoom,
      current: createBotItemsPageGuard(
        openPageKey,
        () => isMounted() && read().pageKey === openPageKey
      ),
      showToast: cur.showToast,
      ...(cur.hostId
        ? {
            hostContext: {
              hostId: cur.hostId,
              executionHost: cur.executionHost,
              getAllClients: cur.getAllClients
            }
          }
        : {})
    })
  }
}
