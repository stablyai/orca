import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { MobileNativeChatForkedFromContext } from './native-chat/transcript/notices/mobile-native-chat-notice-context'
import { forkMobileStructuredChat, startMobileChatWithMessage } from './mobile-structured-chat-fork'
import type { MobileCreatedSessionMessageDraft } from './native-chat/composer/drafts/mobile-created-chat-draft'
import {
  MobileNativeChatForkContext,
  useMobileNativeChatFork
} from './native-chat/history/use-mobile-native-chat-fork'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import type { MobileSessionController } from './use-mobile-session-controller'

function messageDraftFromController(
  controller: MobileSessionController,
  message: NativeChatMessage
): MobileCreatedSessionMessageDraft {
  const journalItem = controller.nativeChatController.nativeChatTurnJournal?.items.find(
    (item) => item.itemId === message.id
  )
  return {
    attachmentIdPrefix: `forked-${message.id}`,
    blocks: journalItem?.body.kind === 'message' ? journalItem.body.blocks : message.blocks
  }
}

/** The chat's "Fork from this response" / "Fork from here" and the chat a "Forked from" divider opens. */
export function MobileNativeChatForkProvider({
  controller,
  children
}: {
  controller: MobileSessionController
  children: React.ReactNode
}): React.JSX.Element {
  const { client, nativeChatController: chat, openNativeSession, worktreeId } = controller
  const { statusPending } = useHostProtocolGates()
  // The controller is rebuilt each render; a fork reads its session state at the press.
  const latestController = useRef(controller)
  useLayoutEffect(() => {
    latestController.current = controller
  })
  const createFork = useCallback(
    (
      agent: TuiAgent,
      forkFrom: StructuredAgentSessionForkSource,
      draftMessage?: NativeChatMessage
    ) => {
      const current = latestController.current
      return forkMobileStructuredChat(
        current,
        agent,
        forkFrom,
        draftMessage ? messageDraftFromController(current, draftMessage) : undefined
      )
    },
    []
  )
  const createFreshChat = useCallback((agent: TuiAgent, draftMessage: NativeChatMessage) => {
    const current = latestController.current
    return startMobileChatWithMessage(
      current,
      agent,
      messageDraftFromController(current, draftMessage),
      nativeChatMessageCopyText(draftMessage)
    )
  }, [])
  const fork = useMobileNativeChatFork({
    client,
    hostCapabilities: controller.hostCapabilities,
    hostStatusPending: statusPending || controller.connState !== 'connected',
    agent: chat.nativeChatAgent,
    sessionId: resolveMobileNativeChatSessionId(controller.activeSessionTab),
    messages: chat.nativeChatSession.messages,
    hasOlder: chat.nativeChatSession.hasOlder ?? chat.nativeChatSession.hasMore,
    turnJournal: chat.nativeChatTurnJournal,
    agentWorking: chat.nativeChatTurnActive,
    sessionForkSupport: chat.nativeChatForkSupport,
    createFork,
    createFreshChat
  })
  // A fork and its source share a workspace and host.
  const openSource = useMemo(
    () =>
      client
        ? (sourceSessionId: string) =>
            void openNativeSession({
              kind: 'history',
              structuredSession: { sessionId: sourceSessionId, workspaceId: worktreeId }
            })
        : undefined,
    [client, openNativeSession, worktreeId]
  )
  return (
    <MobileNativeChatForkContext.Provider value={fork}>
      <MobileNativeChatForkedFromContext.Provider value={openSource}>
        {children}
      </MobileNativeChatForkedFromContext.Provider>
    </MobileNativeChatForkContext.Provider>
  )
}
