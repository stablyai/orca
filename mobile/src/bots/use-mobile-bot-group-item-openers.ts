// Where a group's Items rows lead: a member's chat (this group's room in place, its Home, or that chat
// once its host has the tab ready, else Home, as a card's link does) and a worker where its host finds it.
import { useEffect, useMemo } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import { findBotGroupRoomOfSession, type BotGroup } from '../../../src/shared/bots/bot-group'
import type { BotChatTreeWorker } from '../../../src/shared/bots/bot-chat-tree'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { openMobileStructuredSession } from '../session/native-chat/agent-session/open-mobile-structured-session'
import { botCardChatOpener } from '../session/native-chat/transcript/bot-cards/mobile-bot-card-chat-open'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botHomeWorktreeId } from './host-bots-read'
import type { PhoneBot } from './host-bots-operations'
import { openBotItemWorker } from './items/bot-item-worker-open'
import { useOpenBotHome } from './use-open-bot-home'
import { useRpcClientContext } from '../transport/connection/rpc-client-context'

export function useMobileBotGroupItemOpeners({
  client,
  hostId,
  executionHost,
  group,
  onClose,
  onOpenRoom,
  showToast
}: {
  client: RpcClient | null
  hostId: string
  executionHost?: ExecutionHostId
  group: BotGroup | null
  onClose: () => void
  onOpenRoom: (threadId: string | undefined) => void
  showToast: (message: string) => void
}) {
  const openMobileSession = useOpenMobileSession()
  const openBotHome = useOpenBotHome()
  const rpcClients = useRpcClientContext()
  const chatOpener = useMemo(
    () =>
      botCardChatOpener({
        ready: async (bot, chatId, current) =>
          client
            ? openMobileStructuredSession({
                client,
                current,
                source: {
                  kind: 'history',
                  structuredSession: { sessionId: chatId, workspaceId: botHomeWorktreeId(bot) }
                }
              })
            : { kind: 'superseded' },
        show: (bot, chatId, opened) =>
          openMobileSession({
            hostId,
            executionHost,
            worktreeId: opened.worktreeId,
            paneKey: chatPaneKey(chatId),
            name: bot.name
          }),
        home: (bot, current) =>
          openBotHome(
            { pairedHostId: hostId, executionHost: executionHost ?? LOCAL_EXECUTION_HOST_ID },
            bot,
            {
              current
            }
          )
      }),
    [client, hostId, executionHost, openMobileSession, openBotHome]
  )
  useEffect(() => chatOpener.cancel, [chatOpener])
  return {
    chat: (bot: PhoneBot | undefined, chatId: string | null, home: boolean) => {
      // A newer choice wins over a side chat still waiting on its host.
      chatOpener.cancel()
      onClose()
      const room = group && chatId ? findBotGroupRoomOfSession([group], chatId) : null
      if (room) {
        onOpenRoom(room.threadId)
      } else if (bot && home) {
        chatOpener.home(bot)
      } else if (bot && chatId) {
        chatOpener.open(bot, chatId)
      }
    },
    /** `current`: false once the view that asked is gone, so a late lookup opens nothing. */
    worker: (worker: BotChatTreeWorker, current: () => boolean) => {
      chatOpener.cancel()
      const relayedGroup = executionHost !== undefined && executionHost !== LOCAL_EXECUTION_HOST_ID
      openBotItemWorker(worker, {
        client,
        loaded: [],
        hostContext: {
          hostId,
          executionHost,
          getAllClients: rpcClients.getAllClients
        },
        open: (target, resolvedHost) => {
          if (target.worktreeId) {
            if (
              !resolvedHost &&
              relayedGroup &&
              target.hostId &&
              target.hostId !== LOCAL_EXECUTION_HOST_ID &&
              target.hostId !== executionHost
            ) {
              return
            }
            onClose()
            if (resolvedHost) {
              openMobileSession({
                hostId: resolvedHost.hostId,
                worktreeId: target.worktreeId,
                ...(target.paneKey ? { paneKey: target.paneKey } : {}),
                ...(resolvedHost.executionHost &&
                resolvedHost.executionHost !== LOCAL_EXECUTION_HOST_ID
                  ? { executionHost: resolvedHost.executionHost }
                  : {})
              })
              return
            }
            const workerHost = parseExecutionHostId(target.hostId)
            const targetHost =
              workerHost?.kind === 'runtime'
                ? workerHost.id
                : relayedGroup
                  ? executionHost
                  : undefined
            openMobileSession({
              hostId,
              worktreeId: target.worktreeId,
              ...(target.paneKey ? { paneKey: target.paneKey } : {}),
              ...(targetHost ? { executionHost: targetHost } : {})
            })
          }
        },
        current,
        showToast
      })
    }
  }
}
