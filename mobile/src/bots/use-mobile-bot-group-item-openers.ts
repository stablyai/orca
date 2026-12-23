// Where a group's Items rows lead: a member's chat (this group's room in place, its Home, or that chat
// once its host has the tab ready, else Home, as a card's link does) and a worker where its host finds it.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import { findBotGroupRoomOfSession, type BotGroup } from '../../../src/shared/bots/bot-group'
import type { BotChatTreeWorker } from '../../../src/shared/bots/bot-chat-tree'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import type { MobileGroupRoomTarget } from '../session/native-chat/agent-session/mobile-group-member-room'
import { openMobileStructuredSession } from '../session/native-chat/agent-session/open-mobile-structured-session'
import { botCardChatOpener } from '../session/native-chat/transcript/bot-cards/mobile-bot-card-chat-open'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botGroupRouteHref } from './bot-group-room-host'
import { botHomeWorktreeId } from './core/host-bots-read'
import type { PhoneBot } from './core/host-bots-operations'
import { openBotItemFile, type OpenBotItemFileOptions } from './items/bot-item-file-open'
import { openBotItemWorker } from './items/bot-item-worker-open'
import { useOpenBotHome } from './chats/use-open-bot-home'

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
  const router = useRouteHandoff()
  const t = useMobileTranslation()
  const pushRoom = useCallback(
    ({ groupId, threadId }: MobileGroupRoomTarget) =>
      router.push(botGroupRouteHref(hostId, groupId, executionHost, threadId)),
    [router, hostId, executionHost]
  )
  // Read when the host answers, so a new render's callback never restarts an open still waiting.
  const here = useRef({ groupId: group?.id, open: onOpenRoom })
  useEffect(() => {
    here.current = { groupId: group?.id, open: onOpenRoom }
  })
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
        // Group info that predates this member finds the room only on its host: this room opens in place.
        room: (room) =>
          room.groupId === here.current.groupId ? here.current.open(room.threadId) : pushRoom(room),
        home: (bot, current) =>
          openBotHome(
            { pairedHostId: hostId, executionHost: executionHost ?? LOCAL_EXECUTION_HOST_ID },
            bot,
            {
              current
            }
          )
      }),
    [client, hostId, executionHost, openMobileSession, openBotHome, pushRoom]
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
      const isOtherRemoteHost = (candidateHostId: string | undefined) =>
        relayedGroup &&
        Boolean(candidateHostId) &&
        candidateHostId !== LOCAL_EXECUTION_HOST_ID &&
        candidateHostId !== executionHost
      // Refuse a worker on a different server before dispatch resolution when already inside a relayed group.
      if (isOtherRemoteHost(worker.hostId)) {
        return
      }
      openBotItemWorker(worker, {
        client,
        loaded: [],
        open: (target) => {
          if (target.worktreeId) {
            if (isOtherRemoteHost(target.hostId)) {
              return
            }
            const workerHost = parseExecutionHostId(target.hostId)
            onClose()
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
        room: (room) => {
          onClose()
          if (room.groupId === group?.id) {
            onOpenRoom(room.threadId)
          } else {
            pushRoom(room)
          }
        },
        current,
        showToast
      })
    },
    file: (
      bot: PhoneBot,
      path: string,
      current: () => boolean,
      options?: OpenBotItemFileOptions
    ) => {
      openBotItemFile({
        path,
        router,
        client,
        hostId,
        executionHost,
        worktreeId: botHomeWorktreeId(bot),
        shareViewer: bot.shareViewer,
        t,
        toast: showToast,
        onRequestClose: onClose,
        current,
        ...options
      })
    }
  }
}
