import type { MobileSessionGroups } from './mobile-session-groups'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { mapWithConcurrency } from '../../../src/shared/concurrency/map-with-concurrency'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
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
  children
}: {
  controller: MobileNativeChatForkProviderController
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
  const terminal = tab?.type === 'terminal'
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
    async (agent: TuiAgent, forkFrom: StructuredAgentSessionForkSource, recap?: string) => {
      const current = latestController.current
      // A terminal chat forks into a new terminal resuming a cut copy of its transcript.
      if (current.selection.activeSessionTab?.type === 'terminal' && !recap) {
        await current.terminalCreate.handleCreateTerminal(undefined, {
          sourceChatFork: {
            sessionId: forkFrom.sessionId,
            agent,
            throughEntryId: forkFrom.throughItemId
          }
        })
        return
      }
      return forkMobileStructuredChat(current, agent, forkFrom, recap)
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
      base?: MobileWorktreeForkBase
    ) => {
      const current = latestController.current
      return forkMobileStructuredChatIntoWorktree({
        mode,
        recap,
        openIn,
        base,
        terminal: current.selection.activeSessionTab?.type === 'terminal',
        sourceLabel: current.selection.activeSessionTab?.title || undefined,
        client: current.connection.client,
        sourceWorktreeId: current.route.worktreeId,
        agent,
        forkFrom,
        worktreeCreateIdempotency: getWorktreeCreateCutoverSupport(),
        showToast: current.feedback.showToast,
        openWorktree: (worktreeId, name, warning) =>
          current.route.router.push(
            workspaceRouteHref(
              hostNewWorktreeSessionRoute(
                current.route.hostId,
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
      // A subagent works on an exact copy; a recap-only chat says so rather than opening a plain fork.
      if (mode === 'subagent' && !fork.copyOffered()) {
        latestController.current.feedback.showToast(
          translate(
            'chat.fork.subagent.noCopy',
            'This chat can’t be copied exactly, so it can’t fork as a background subagent.'
          ),
          3500
        )
        return true
      }
      const honoured =
        fork.worktreeForkOffered() &&
        (mode !== 'subagent' ||
          (latestController.current.selection.activeSessionTab?.type !== 'terminal' &&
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
      latestController.current.feedback.showToast(
        translate('chat.fork.worktree.nothing', 'There’s no response to fork yet.'),
        3000
      ),
    []
  )
  useMobileWorktreeForkRequest(
    { hostId: controller.route.hostId, worktreeId, tabId: tab?.id },
    openLatestForkSheet,
    showNothingToFork
  )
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
    <MobileNativeChatForkContext.Provider value={forkContext}>
      <MobileNativeChatForkedFromContext.Provider value={openSource}>
        {children}
      </MobileNativeChatForkedFromContext.Provider>
      {forkSheet.sheet}
    </MobileNativeChatForkContext.Provider>
  )
}
