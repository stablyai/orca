import type { BotChatTreeWorker } from '../../../src/shared/bots/bot-chat-tree'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { openBotItemWorker } from './items/bot-item-worker-open'
import type { BotChatTreeActions } from './chat-tree/MobileBotChatTree'
import type { usePhoneBotChatTree } from './chat-tree/use-phone-bot-chat-tree'

export function useMobileBotPanelWorkerOpen(
  props: {
    client: RpcClient | null
    hostId: string
    executionHost?: ExecutionHostId
    treeActions: Pick<BotChatTreeActions, 'openWorker'>
    onOpenRoom: Parameters<typeof openBotItemWorker>[1]['room']
  },
  tree: ReturnType<typeof usePhoneBotChatTree>,
  current: () => boolean,
  showToast: (message: string) => void
) {
  const rpcClients = useRpcClientContext()
  return (worker: BotChatTreeWorker) =>
    openBotItemWorker(worker, {
      client: props.client,
      loaded: tree.kind === 'tree' ? tree.chats.flatMap((c) => [...c.running, ...c.finished]) : [],
      open: props.treeActions.openWorker,
      room: props.onOpenRoom,
      current,
      showToast,
      hostContext: {
        hostId: props.hostId,
        executionHost: props.executionHost,
        getAllClients: rpcClients.getAllClients
      }
    })
}
