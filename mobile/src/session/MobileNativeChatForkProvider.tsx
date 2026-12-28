import type { MobileSessionGroups } from './mobile-session-groups'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { mapWithConcurrency } from '../../../src/shared/concurrency/map-with-concurrency'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { waitForRpcClientReconnected } from '../transport/rpc/rpc-client-reconnect-wait'
import {
  saveMobileChatImage,
  NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS
} from './native-chat/composer/attachments/mobile-native-chat-image-attachment'
import { useOptionalRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import {
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY
} from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { journalRowReplyText } from '../../../src/shared/agent-session/view/messages/antigravity-invented-user-turn'
import type { StructuredAgentSessionForkSource } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { MobileNativeChatForkedFromContext } from './native-chat/transcript/notices/mobile-native-chat-notice-context'
import {
  forkMobileStructuredChat,
  startMobileChatWithMessage,
  type MobileStructuredChatForkScope
} from './mobile-structured-chat-fork'
import {
  applyQueuedMobileCreatedSessionDraft,
  MOBILE_DATA_IMAGE_URL_RE,
  mobileCreatedChatDraftBlockedMessage,
  type MobileCreatedSessionMessageDraft
} from './native-chat/composer/drafts/mobile-created-chat-draft'
import { readMobileNativeChatItem } from './native-chat/transcript/projection/mobile-native-chat-item-read'
import {
  MobileNativeChatForkContext,
  useMobileNativeChatFork
} from './native-chat/history/use-mobile-native-chat-fork'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'

export type prepareMessageDraftController = Pick<
  MobileSessionGroups,
  'connection' | 'selection' | 'feedback' | 'nativeChat' | 'accessorySelection'
>

async function prepareMessageDraft(
  controller: prepareMessageDraftController,
  message: NativeChatMessage,
  phoneAttachments: boolean
): Promise<{ draft: MobileCreatedSessionMessageDraft; fallbackText: string } | null> {
  const report = (text: string) => {
    triggerError()
    controller.feedback.showToast(text, 3000)
    return null
  }
  const chat = controller.nativeChat.nativeChatController
  const item = chat.nativeChatTurnJournal?.items.find((entry) => entry.itemId === message.id)
  const needsFull =
    !(item?.body.kind === 'message' && !item.shortened) &&
    Boolean(item?.shortened || message.shortened)
  const loaded =
    needsFull && chat.nativeChatItemSource
      ? await readMobileNativeChatItem(chat.nativeChatItemSource, message.id).catch(() => null)
      : null
  const rawBlocks = !needsFull
    ? item?.body.kind === 'message'
      ? item.body.blocks
      : message.blocks
    : loaded?.itemId === message.id && loaded.body.kind === 'message' && !loaded.shortened
      ? loaded.body.blocks
      : message.shortened
        ? null
        : message.blocks
  if (!rawBlocks) {
    return report(
      translate('chat.newChat.fullMessageUnavailable', "Couldn't load the full message.")
    )
  }
  const tab = controller.selection.activeSessionTab
  const attachmentSessionId =
    phoneAttachments && tab?.type === 'agent-session' ? tab.sessionId : null
  let connection: Promise<string | null> | undefined
  let reconnectDeadline: number | undefined
  let uncopyableImages = 0
  // A message can contain more images than the host has upload slots.
  const blocks = await mapWithConcurrency(rawBlocks, 2, async (block) => {
    if (block.type === 'text') {
      return { ...block, text: journalRowReplyText(message.id, message.role, block.text) }
    }
    if (block.type !== 'image-ref' || block.path) {
      return block
    }
    const client = controller.connection.client
    if (block.url && MOBILE_DATA_IMAGE_URL_RE.test(block.url) && client) {
      try {
        connection ??= controller.accessorySelection.getActiveWorktreeConnectionId()
        const connectionId = await connection
        return {
          ...block,
          path: await saveMobileChatImage(client, block.url, {
            attachmentSessionId: connectionId ? null : attachmentSessionId,
            connectionId,
            waitForReconnect: () => {
              reconnectDeadline ??= Date.now() + NATIVE_CHAT_IMAGE_UPLOAD_RECONNECT_WAIT_MS
              return waitForRpcClientReconnected(
                client,
                Math.max(0, reconnectDeadline - Date.now())
              )
            }
          })
        }
      } catch {}
    }
    uncopyableImages += 1
    return block
  })
  const fallbackText = nativeChatMessageCopyText({ role: message.role, blocks })
  const hasImage = blocks.some((b) => b.type === 'image-ref' && Boolean(b.path))
  if (uncopyableImages > 0 && !hasImage && !fallbackText.trim()) {
    return report(translate('chat.newChat.imageCopyFailed', "Couldn't copy this message's image."))
  }
  return {
    draft: {
      attachmentIdPrefix: `copied-${message.id}`,
      blocks,
      ...(uncopyableImages > 0 ? { uncopyableImages } : {})
    },
    fallbackText
  }
}

export type MobileNativeChatForkProviderController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'selection'
  | 'feedback'
  | 'nativeChat'
  | 'terminalCreate'
  | 'nativeSessions'
  | 'fileActions'
> &
  prepareMessageDraftController &
  MobileStructuredChatForkScope

/** The chat's "Fork from this response" and the chat a "Forked from" divider opens. */
export function MobileNativeChatForkProvider({
  controller,
  onForked,
  children
}: {
  controller: MobileNativeChatForkProviderController
  onForked: (client: RpcClient, sourceSessionId: string, forkSessionId: string) => void
  children: React.ReactNode
}): React.JSX.Element {
  const { client } = controller.connection
  const { nativeChatController: chat } = controller.nativeChat
  const { openNativeSession } = controller.nativeSessions
  const { rememberItemChat } = controller.fileActions.itemReturn
  const { worktreeId } = controller.route
  const { statusPending } = useHostProtocolGates()
  const supportsPasteId = useOptionalRouteCapability(AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY)
  const phoneAttachments = useOptionalRouteCapability(
    AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const tab = controller.selection.activeSessionTab
  const draftTarget =
    tab?.type === 'agent-session'
      ? tab.sessionId
      : tab?.type === 'terminal' && tab.terminal
        ? `terminal:${tab.terminal}`
        : null
  // The controller is rebuilt each render; a fork reads its session state at the press.
  const latestController = useRef(controller)
  useLayoutEffect(() => {
    latestController.current = controller
  })
  useLayoutEffect(() => {
    if (
      applyQueuedMobileCreatedSessionDraft(
        controller.route.hostId,
        worktreeId,
        draftTarget,
        tab?.id
      ) === 'blocked'
    ) {
      latestController.current.feedback.showToast(mobileCreatedChatDraftBlockedMessage(), 3500)
    }
  }, [controller.route.hostId, worktreeId, draftTarget, tab?.id])
  const createFork = useCallback(
    async (agent: TuiAgent, forkFrom: StructuredAgentSessionForkSource) => {
      const c = latestController.current
      const forkSessionId = await forkMobileStructuredChat(c, agent, forkFrom)
      if (forkSessionId && c.connection.client) {
        onForked(c.connection.client, forkFrom.sessionId, forkSessionId)
      }
    },
    [onForked]
  )
  const createNewChat = useCallback(
    (agent: TuiAgent, msg: NativeChatMessage, onCopy?: (text: string) => void) => {
      const c = latestController.current
      return startMobileChatWithMessage(
        c,
        agent,
        () => prepareMessageDraft(c, msg, phoneAttachments && supportsPasteId),
        onCopy
      )
    },
    [phoneAttachments, supportsPasteId]
  )
  const fork = useMobileNativeChatFork({
    client,
    hostCapabilities: controller.connection.hostCapabilities,
    hostStatusPending: statusPending || controller.connection.connState !== 'connected',
    agent: chat.nativeChatAgent,
    sessionId: resolveMobileNativeChatSessionId(controller.selection.activeSessionTab),
    messages: chat.nativeChatSession.messages,
    turnJournal: chat.nativeChatTurnJournal,
    agentWorking: chat.nativeChatTurnActive,
    sessionForkSupport: chat.nativeChatForkSupport,
    createFork,
    createNewChat
  })
  // A fork and its source share a workspace and host.
  const openSource = useMemo(
    () =>
      client
        ? (sourceSessionId: string) =>
            void openNativeSession(
              {
                kind: 'history',
                structuredSession: { sessionId: sourceSessionId, workspaceId: worktreeId }
              },
              { onOpened: (chat) => rememberItemChat(chat, null) }
            )
        : undefined,
    [client, openNativeSession, rememberItemChat, worktreeId]
  )
  return (
    <MobileNativeChatForkContext.Provider value={fork}>
      <MobileNativeChatForkedFromContext.Provider value={openSource}>
        {children}
      </MobileNativeChatForkedFromContext.Provider>
    </MobileNativeChatForkContext.Provider>
  )
}
