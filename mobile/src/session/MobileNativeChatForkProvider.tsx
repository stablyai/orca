import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { saveMobileClipboardImageAsTempFile } from '../files/attachments/mobile-clipboard-image'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { journalRowReplyText } from '../../../src/shared/agent-session/view/messages/antigravity-invented-user-turn'
import type { StructuredAgentSessionForkSource } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { NativeChatMessage } from '../../../src/shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { MobileNativeChatForkedFromContext } from './native-chat/transcript/notices/mobile-native-chat-notice-context'
import { forkMobileStructuredChat, startMobileChatWithMessage } from './mobile-structured-chat-fork'
import {
  applyQueuedMobileCreatedSessionDraft,
  MOBILE_DATA_IMAGE_URL_RE,
  mobileCreatedChatDraftBlockedMessage,
  type MobileCreatedSessionMessageDraft
} from './native-chat/composer/drafts/mobile-created-chat-draft'
import { readMobileNativeChatItem } from './native-chat/transcript/projection/mobile-native-chat-item-read'
import {
  forkMobileStructuredChatIntoWorktree,
  mobileSubagentForkAvailable,
  type MobileWorktreeForkBase,
  type MobileWorktreeForkMode
} from './mobile-structured-chat-worktree-fork'
import { useMobileWorktreeForkRequest } from './native-chat/history/mobile-native-chat-worktree-fork-requests'
import { useNewWorktreeRuntimeCapabilities } from '../new-workspace/creation/worktree-create-capability'
import {
  createdWorkspaceWarning,
  hostNewWorktreeSessionRoute
} from '../host-new-worktree-session-route'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref
} from '../navigation/workspace-execution-host'
import { MobileNativeChatForkContext } from './native-chat/history/mobile-native-chat-fork-contract'
import { useMobileNativeChatFork } from './native-chat/history/use-mobile-native-chat-fork'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import { useMobileChatForkSheet } from './chat-fork/use-mobile-chat-fork-sheet'
import type { MobileSessionController } from './use-mobile-session-controller'

async function prepareMessageDraft(
  controller: MobileSessionController,
  message: NativeChatMessage
): Promise<{ draft: MobileCreatedSessionMessageDraft; fallbackText: string } | null> {
  const report = (text: string) => {
    triggerError()
    controller.showToast(text, 3000)
    return null
  }
  const chat = controller.nativeChatController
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
  let connId: Promise<string | null> | undefined
  let uncopyableImages = 0
  const blocks = await Promise.all(
    rawBlocks.map(async (block) => {
      if (block.type === 'text') {
        return { ...block, text: journalRowReplyText(message.id, message.role, block.text) }
      }
      if (block.type !== 'image-ref' || block.path) {
        return block
      }
      if (block.url && MOBILE_DATA_IMAGE_URL_RE.test(block.url) && controller.client) {
        try {
          connId ??= controller.getActiveWorktreeConnectionId()
          return {
            ...block,
            path: await saveMobileClipboardImageAsTempFile(controller.client, block.url, {
              connectionId: await connId
            })
          }
        } catch {}
      }
      uncopyableImages += 1
      return block
    })
  )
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

/** The chat's "Fork from this response" and the chat a "Forked from" divider opens. */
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
  // The controller is rebuilt each render; a fork reads its session state at the press.
  const latestController = useRef(controller)
  useLayoutEffect(() => {
    latestController.current = controller
  })
  const terminal = controller.activeSessionTab?.type === 'terminal'
  useLayoutEffect(() => {
    if (
      applyQueuedMobileCreatedSessionDraft(controller.hostId, worktreeId, draftTarget, tab?.id) ===
      'blocked'
    ) {
      latestController.current.showToast(mobileCreatedChatDraftBlockedMessage(), 3500)
    }
  }, [controller.hostId, worktreeId, draftTarget, tab?.id])
  const createFork = useCallback(
    async (
      agent: TuiAgent,
      forkFrom: StructuredAgentSessionForkSource,
      recap?: string,
      name?: string
    ) => {
      const current = latestController.current
      // A terminal chat forks into a new terminal resuming a cut copy of its transcript.
      if (current.activeSessionTab?.type === 'terminal' && !recap) {
        await current.handleCreateTerminal(undefined, {
          sourceChatFork: {
            sessionId: forkFrom.sessionId,
            agent,
            throughEntryId: forkFrom.throughItemId,
            ...(name ? { name } : {})
          }
        })
        return
      }
      return forkMobileStructuredChat(current, agent, forkFrom, recap, name)
    },
    []
  )
  const executionHost = useWorkspaceExecutionHost()
  const { getWorktreeCreateCutoverSupport } = useNewWorktreeRuntimeCapabilities(client, true)
  const createWorktreeFork = useCallback(
    (
      agent: TuiAgent,
      forkFrom: StructuredAgentSessionForkSource,
      mode: MobileWorktreeForkMode,
      recap?: string,
      openIn?: Parameters<typeof forkMobileStructuredChatIntoWorktree>[0]['openIn'],
      chatName?: string,
      base?: MobileWorktreeForkBase
    ) => {
      const current = latestController.current
      return forkMobileStructuredChatIntoWorktree({
        mode,
        recap,
        openIn,
        chatName,
        base,
        terminal: current.activeSessionTab?.type === 'terminal',
        sourceLabel: current.activeSessionTab?.title || undefined,
        client: current.client,
        sourceWorktreeId: current.worktreeId,
        agent,
        forkFrom,
        worktreeCreateIdempotency: getWorktreeCreateCutoverSupport(),
        showToast: current.showToast,
        openWorktree: (worktreeId, name, warning) =>
          current.router.push(
            workspaceRouteHref(
              hostNewWorktreeSessionRoute(
                current.hostId,
                worktreeId,
                name,
                createdWorkspaceWarning(warning)
              ),
              executionHost
            )
          )
      })
    },
    [executionHost, getWorktreeCreateCutoverSupport]
  )
  const createNewChat = useCallback(
    (agent: TuiAgent, msg: NativeChatMessage, onCopy?: (text: string) => void) => {
      const c = latestController.current
      return startMobileChatWithMessage(c, agent, () => prepareMessageDraft(c, msg), onCopy)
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
    turnJournal: chat.nativeChatTurnJournal,
    agentWorking: chat.nativeChatTurnActive,
    sessionForkSupport: chat.nativeChatForkSupport,
    createFork,
    terminal,
    createNewChat
  })
  const forkSheet = useMobileChatForkSheet({
    fork,
    controller,
    latestController,
    createFork,
    createWorktreeFork,
    executionHost
  })
  const { open: openForkSheet } = forkSheet
  const forkContext = useMemo(() => ({ ...fork, openSheet: openForkSheet }), [fork, openForkSheet])
  // The header's and tab sheet's fork items open the sheet at their own preset, never a weaker one.
  const openLatestForkSheet = useCallback(
    (mode: MobileWorktreeForkMode): boolean => {
      const honoured =
        fork.worktreeForkOffered() &&
        (mode !== 'subagent' ||
          (latestController.current.activeSessionTab?.type !== 'terminal' &&
            mobileSubagentForkAvailable(fork.hostCapabilities())))
      const message = honoured ? fork.latestForkable() : undefined
      if (message) {
        openForkSheet(message, mode)
      }
      return !!message
    },
    [fork, openForkSheet]
  )
  const showNothingToFork = useCallback(
    () =>
      latestController.current.showToast(
        translate('chat.fork.worktree.nothing', 'There’s no response to fork yet.'),
        3000
      ),
    []
  )
  useMobileWorktreeForkRequest(
    { hostId: controller.hostId, worktreeId },
    openLatestForkSheet,
    showNothingToFork
  )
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
    <MobileNativeChatForkContext.Provider value={forkContext}>
      <MobileNativeChatForkedFromContext.Provider value={openSource}>
        {children}
      </MobileNativeChatForkedFromContext.Provider>
      {forkSheet.sheet}
    </MobileNativeChatForkContext.Provider>
  )
}
