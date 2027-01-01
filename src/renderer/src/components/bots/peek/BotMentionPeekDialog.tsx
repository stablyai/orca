// Live quick-peek chat lightbox container for clickable bot mentions without switching workspace context.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { botTarget } from '@/lib/bot-hosts'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import {
  canMoveBetweenWindows,
  claimWindowItem,
  currentWindowKey,
  getWindowMoveDestinations,
  routeWorkspaceSelectionToOwner,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { describeRendererWindowClaim } from '@/lib/workspace/ownership/describe-window-claim'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import { openBotSession } from '@/components/bots/chats/bot-session-open'
import { useStructuredAgentSessionRead } from '@/components/native-chat/session/structured/read/use-structured-agent-session-read'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'
import { projectStructuredAgentSessionMessages } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import { pendingStructuredSessionPrompts } from '#shared/agent-session/view/structured-agent-session-message-projection'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotWindowClaim } from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  hasBotMentionPeekBack,
  readBotMentionPeekRequest,
  stepBackBotMentionPeek,
  takeBotMentionPeekReturnFocus
} from './bot-mention-peek-modal'
import {
  BotMentionPeekContent,
  BotMentionPeekDialogFrame,
  type BotMentionPeekWindowAction
} from './BotMentionPeekSurface'

function readCurrentOrigin(): { worktreeId: string | null; tabId: string | null } {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  const tabId = worktreeId ? (selectActiveTabForWorktree(state, worktreeId)?.id ?? null) : null
  return { worktreeId, tabId }
}

function BotMentionPeekSessionContent({
  bot,
  sessionId,
  chatId,
  hostLabel,
  windowAction,
  canGoBack,
  onGoBack,
  onJumpToBot
}: {
  bot: Bot
  sessionId: string
  chatId?: string
  hostLabel: string | null
  windowAction: BotMentionPeekWindowAction | null
  canGoBack: boolean
  onGoBack: () => void
  onJumpToBot: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const target = useMemo(() => botTarget(bot), [bot])
  // Read without marking unread messages seen: the user is only peeking.
  const read = useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible: true,
    isViewed: false,
    showsReplyText: true
  })
  const messages = useMemo(
    () => projectStructuredAgentSessionMessages(read.state.items, [], read.state.submissions),
    [read.state.items, read.state.submissions]
  )
  const pendingPrompts = useMemo(
    () =>
      pendingStructuredSessionPrompts({
        journalItems: read.state.items,
        currentRequests: read.state.currentRequests,
        actionablePromptIds: read.state.actionablePromptIds
      }),
    [read.state.items, read.state.currentRequests, read.state.actionablePromptIds]
  )
  const isWorking = read.state.latestTurn?.turn.state === 'running'
  const session = useMemo<NativeChatLiveSession>(
    () => ({
      messages,
      agent: bot.agent,
      sessionId,
      transcriptIdentity: `bot-mention-peek:${bot.hostId}:${sessionId}`,
      status:
        read.state.status === 'error'
          ? 'error'
          : read.state.status === 'loading' && messages.length === 0
            ? 'loading'
            : isWorking
              ? 'working'
              : messages.length === 0
                ? 'empty'
                : 'ready',
      readPhase:
        read.state.status === 'loading'
          ? 'loading'
          : read.state.status === 'error'
            ? 'error'
            : 'ready',
      readCurrent: read.readCurrent,
      catchUpFailed: read.catchUpFailed,
      hasMore: read.state.hasOlder,
      loadingEarlier: read.loadingOlder,
      olderHistoryGeneration: read.olderHistoryGeneration,
      initialHistoryAutoLoad: read.initialHistoryAutoLoad,
      loadEarlier: read.loadOlder,
      retainHistory: read.retainHistory,
      trimHistory: read.trimHistory,
      keepPageFrom: read.keepPageFrom,
      ...(read.state.error ? { error: read.state.error } : {})
    }),
    [bot.agent, bot.hostId, isWorking, messages, read, sessionId]
  )
  const errorMessage =
    read.state.status === 'error'
      ? (read.state.error ??
        t('bots.mentionPeek.hostUnreachable', 'Could not reach this bot host right now.'))
      : null

  const peekVisualOwner = useMemo<NativeChatVisualOwner>(
    () => ({
      target,
      sessionId,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId)
    }),
    [bot.folderWorkspaceId, sessionId, target]
  )

  return (
    <NativeChatVisualOwnerContext.Provider value={peekVisualOwner}>
      <BotMentionPeekContent
        bot={bot}
        hostLabel={hostLabel}
        chatId={chatId}
        session={session}
        journalItems={read.state.items}
        journalSubmissions={read.state.submissions}
        journalLatestTurn={read.state.latestTurn}
        isWorking={isWorking}
        needsDecision={pendingPrompts.length > 0}
        errorMessage={errorMessage}
        canGoBack={canGoBack}
        onGoBack={onGoBack}
        onJumpToBot={onJumpToBot}
        windowAction={windowAction}
      />
    </NativeChatVisualOwnerContext.Provider>
  )
}

export default function BotMentionPeekDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const request = readBotMentionPeekRequest(modalData)
  const requestChatId = request?.chatId
  const bots = useBots(true, 'catalog')
  const bot = useMemo(
    () =>
      request
        ? (bots.find((entry) => entry.id === request.botId && entry.hostId === request.hostId) ??
          null)
        : null,
    [bots, request]
  )
  const hostLabel = useBotHostLabel(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const remoteHost = bot !== null && bot.hostId !== LOCAL_EXECUTION_HOST_ID
  const liveHostIds = useLiveBotHostIds(remoteHost)
  const hostOffline = remoteHost && !liveHostIds.includes(bot.hostId)
  const ownershipSnapshot = useWindowOwnershipSnapshot()

  // Close automatically if another action navigated the underlying workspace away.
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const [openedOrigin] = useState(readCurrentOrigin)
  useEffect(() => {
    if (activeWorktreeId !== openedOrigin.worktreeId) {
      closeModal()
    }
  }, [activeWorktreeId, closeModal, openedOrigin.worktreeId])

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      event.preventDefault()
      const returnFocusTo = takeBotMentionPeekReturnFocus()
      const currentOrigin = readCurrentOrigin()
      const stayed =
        currentOrigin.worktreeId === openedOrigin.worktreeId &&
        currentOrigin.tabId === openedOrigin.tabId
      if (stayed && returnFocusTo?.isConnected) {
        returnFocusTo.focus({ preventScroll: true })
      }
    },
    [openedOrigin.tabId, openedOrigin.worktreeId]
  )

  const handleJumpToBot = useCallback(() => {
    if (!bot) {
      return
    }
    takeBotMentionPeekReturnFocus()
    closeModal()
    if (requestChatId) {
      openBotSession(bot, requestChatId)
    } else {
      void openBotHomeTab(bot)
    }
  }, [bot, closeModal, requestChatId])

  const windowAction = useMemo<BotMentionPeekWindowAction | null>(() => {
    if (!bot || !canMoveBetweenWindows()) {
      return null
    }
    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId: bot.hostId,
      homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
      botId: bot.id
    }
    const resolved = getWindowMoveDestinations(claim, {
      snapshot: ownershipSnapshot,
      available: !hostOffline,
      allowReleaseWhenUnavailable: true,
      describeClaim: (candidate) =>
        describeRendererWindowClaim(candidate, useAppStore.getState(), t)
    })
    if (!resolved) {
      return null
    }
    const thisWindowKey = currentWindowKey()
    const ownerKey = resolved.currentOwnerWindowKey
    if (ownerKey !== thisWindowKey) {
      return {
        kind: 'show-window',
        onTrigger: () => {
          takeBotMentionPeekReturnFocus()
          closeModal()
          routeWorkspaceSelectionToOwner(claim.homeWorkspaceKey, bot.hostId)
        }
      }
    }
    if (!resolved.canOpenInNewWindow) {
      return null
    }
    return {
      kind: 'new-window',
      disabled: hostOffline,
      onTrigger: () => {
        void claimWindowItem(claim, 'new-window', { sourceWindowKey: ownerKey })
          .then((result) => {
            if (result.ok) {
              takeBotMentionPeekReturnFocus()
              closeModal()
            } else if (result.code !== 'commit_failed' || thisWindowKey !== ownerKey) {
              toast.error(formatBotClaimRefusal(result.code, t))
            }
          })
          .catch((error: unknown) => {
            toast.error(
              error instanceof Error
                ? error.message
                : t('bots.windowMenu.failed', 'Could not open bot in a new window.')
            )
          })
      }
    }
  }, [bot, closeModal, hostOffline, ownershipSnapshot, t])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        closeModal()
      }
    },
    [closeModal]
  )

  if (!request) {
    return null
  }

  const sessionId = requestChatId ?? bot?.chatSessionId ?? null
  const canGoBack = hasBotMentionPeekBack()

  // Keep one Dialog frame mounted across chained peeks, session-id updates, and missing-bot states
  // so Radix teardown runs only on an actual final dismissal.
  return (
    <BotMentionPeekDialogFrame
      open
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={handleCloseAutoFocus}
    >
      {bot && sessionId ? (
        <BotMentionPeekSessionContent
          key={`${bot.hostId}:${bot.id}:${sessionId}`}
          bot={bot}
          sessionId={sessionId}
          chatId={requestChatId}
          hostLabel={hostLabel}
          windowAction={windowAction}
          canGoBack={canGoBack}
          onGoBack={stepBackBotMentionPeek}
          onJumpToBot={handleJumpToBot}
        />
      ) : (
        <BotMentionPeekContent
          bot={bot}
          hostLabel={hostLabel}
          chatId={requestChatId}
          session={null}
          canGoBack={canGoBack}
          onGoBack={stepBackBotMentionPeek}
          onJumpToBot={bot ? handleJumpToBot : undefined}
          windowAction={windowAction}
        />
      )}
    </BotMentionPeekDialogFrame>
  )
}
