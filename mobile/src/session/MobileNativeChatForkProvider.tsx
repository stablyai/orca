import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { saveMobileClipboardImageAsTempFile } from '../files/attachments/mobile-clipboard-image'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { MobileNativeChatForkedFromContext } from './native-chat/transcript/notices/mobile-native-chat-notice-context'
import { forkMobileStructuredChat, startMobileChatWithMessage } from './mobile-structured-chat-fork'
import {
  applyQueuedMobileCreatedSessionDraft,
  type MobileCreatedSessionMessageDraft
} from './native-chat/composer/drafts/mobile-created-chat-draft'
import { readMobileNativeChatItem } from './native-chat/transcript/projection/mobile-native-chat-item-read'
import {
  MobileNativeChatForkContext,
  useMobileNativeChatFork
} from './native-chat/history/use-mobile-native-chat-fork'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import type { MobileSessionController } from './use-mobile-session-controller'

const DATA_IMAGE_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,/i

async function prepareMessageDraft(
  controller: MobileSessionController,
  message: NativeChatMessage
): Promise<{ draft: MobileCreatedSessionMessageDraft; fallbackText: string } | null> {
  const report = (text: string) => {
    triggerError()
    controller.showToast(text, 3000)
    return null
  }
  const item = controller.nativeChatController.nativeChatTurnJournal?.items.find(
    (entry) => entry.itemId === message.id
  )
  const needsFull =
    !(item?.body.kind === 'message' && !item.shortened) &&
    Boolean(item?.shortened || message.shortened)
  const source = needsFull ? controller.nativeChatController.nativeChatItemSource : null
  const loaded = source
    ? await readMobileNativeChatItem(source, message.id).catch(() => null)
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
    return report(translate('chat.fork.fullMessageUnavailable', "Couldn't load the full message."))
  }
  let connId: Promise<string | null> | undefined
  let uncopyableImages = 0
  const blocks = await Promise.all(
    rawBlocks.map(async (block) => {
      if (block.type !== 'image-ref' || block.path) {
        return block
      }
      if (block.url && DATA_IMAGE_URL_RE.test(block.url) && controller.client) {
        try {
          connId ??= controller.getActiveWorktreeConnectionId()
          const path = await saveMobileClipboardImageAsTempFile(controller.client, block.url, {
            connectionId: await connId
          })
          return { ...block, path }
        } catch {}
      }
      uncopyableImages += 1
      return block
    })
  )
  const fallbackText = nativeChatMessageCopyText({ role: message.role, blocks })
  const hasImage = blocks.some((b) => b.type === 'image-ref' && Boolean(b.path))
  if (uncopyableImages > 0 && !hasImage && !fallbackText.trim()) {
    return report(translate('chat.fork.imageCopyFailed', "Couldn't copy this message's image."))
  }
  const draft: MobileCreatedSessionMessageDraft = {
    attachmentIdPrefix: `forked-${message.id}`,
    blocks,
    ...(uncopyableImages > 0 ? { uncopyableImages } : {})
  }
  return { draft, fallbackText }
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
  const tab = controller.activeSessionTab
  const draftTarget =
    tab?.type === 'agent-session'
      ? tab.sessionId
      : tab?.type === 'terminal' && tab.terminal
        ? `terminal:${tab.terminal}`
        : null
  useLayoutEffect(() => {
    applyQueuedMobileCreatedSessionDraft(controller.hostId, worktreeId, draftTarget, tab?.id)
  }, [controller.hostId, worktreeId, draftTarget, tab?.id])
  // The controller is rebuilt each render; a fork reads its session state at the press.
  const latestController = useRef(controller)
  useLayoutEffect(() => {
    latestController.current = controller
  })
  const createFork = useCallback(
    async (
      agent: TuiAgent,
      forkFrom: StructuredAgentSessionForkSource,
      draftMessage?: NativeChatMessage
    ) => {
      const current = latestController.current
      const prepared =
        draftMessage && current.client && !current.creatingTerminalRef.current
          ? await prepareMessageDraft(current, draftMessage)
          : undefined
      if (prepared !== null) {
        await forkMobileStructuredChat(current, agent, forkFrom, prepared?.draft)
      }
    },
    []
  )
  const createFreshChat = useCallback(
    async (
      agent: TuiAgent,
      draftMessage: NativeChatMessage,
      onResolvedCopyText?: (text: string) => void
    ) => {
      const current = latestController.current
      const prepared =
        current.client && !current.creatingTerminalRef.current
          ? await prepareMessageDraft(current, draftMessage)
          : { draft: { attachmentIdPrefix: '', blocks: [] }, fallbackText: '' }
      if (prepared) {
        if (prepared.fallbackText) {
          onResolvedCopyText?.(prepared.fallbackText)
        }
        await startMobileChatWithMessage(current, agent, prepared.draft, prepared.fallbackText)
      }
    },
    []
  )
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
