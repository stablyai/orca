import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen, watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import { watchChatOpenPickFence } from './agent-session/open/chat-open-still-wanted'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from './agent-session/structured-agent-session-tab-activation'
import { readHostBots } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { botHostTarget, callBotRpc, type BotRef } from './bot-hosts'
import {
  readSharedBotPendingOpen,
  readSharedBotPendingOpenRevision,
  rememberSharedBotOpen,
  type BotHomeOpenOptions
} from './shared-bot-pending-open'
import { isSharedBotPlaceholder } from './shared-bot-placeholder'
import { activateAndRevealFolderWorkspace } from './workspace/activation/worktree-activation'
import {
  isTabOwnedByThisWindow,
  routeWorkspaceSelectionToOwner
} from './workspace/ownership/window-ownership-client'
import {
  isBotHomeTabOwnedLocally,
  isFromOwnerRouting,
  routeBotHomeTabToOwner
} from './workspace/ownership/route-bot-open'

/** Keeps the bot's Chat, its Home tab, or creates one if it has none that still fits. */
export async function openBotChat(bot: BotRef, rpc?: BotHomeOpenOptions['rpc']): Promise<string> {
  const { sessionId } = await callBotRpc<{ sessionId: string }>(
    bot,
    'bots.chat.open',
    { botId: bot.id },
    rpc
  )
  await refreshBotHost(bot.hostId)
  return sessionId
}

/** False when the home is not in the catalog (or not reachable) yet. */
export const openBotHome = (bot: Bot): boolean =>
  activateAndRevealFolderWorkspace(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    // Its surface is this account's Home chat, which BotHomeChat opens on the page: never a seeded terminal.
    providesInitialSurface: true,
    ...(isFromOwnerRouting() ? { fromOwnerRouting: true } : {})
  }) !== false

function selectLocalActiveTabForWorktree(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  hostId: Bot['hostId']
) {
  const activeTab = selectActiveTabForWorktree(state, worktreeId)
  if (activeTab && isTabOwnedByThisWindow(worktreeId, activeTab.id, hostId)) {
    return activeTab
  }
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  for (const group of state.groupsByWorktree[worktreeId] ?? []) {
    if (!group.activeTabId) {
      continue
    }
    const candidate = tabs.find((tab) => tab.id === group.activeTabId)
    if (candidate && isTabOwnedByThisWindow(worktreeId, candidate.id, hostId)) {
      return candidate
    }
  }
  return null
}

/**
 * Opens the bot's workspace on its last active tab, falling back to Home only when the workspace
 * isn't in the catalog yet or has no live active tab.
 */
export async function openBotWorkspace(
  bot: Bot,
  options?: Omit<BotHomeOpenOptions, 'draft'>
): Promise<boolean> {
  // A shared agent its host hasn't listed yet has no home to open: it opens once listed.
  if (isSharedBotPlaceholder(bot)) {
    return rememberSharedBotOpen(bot, (listed, current) =>
      openBotWorkspace(listed, { ...options, current })
    )
  }
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  if (options?.current?.() === false) {
    return false
  }
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  // Route popped-out bots via workspace selection so the owning window keeps its active chat instead of forcing Home.
  if (!isFromOwnerRouting() && routeWorkspaceSelectionToOwner(worktreeId, bot.hostId)) {
    return true
  }
  const hadPending = readSharedBotPendingOpen() !== null
  const opened =
    Boolean(useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) && openBotHome(bot)
  const activeTab = opened
    ? selectLocalActiveTabForWorktree(useAppStore.getState(), worktreeId, bot.hostId)
    : null
  if (activeTab) {
    const currentState = useAppStore.getState()
    if (currentState.activeGroupIdByWorktree[worktreeId] !== activeTab.groupId) {
      currentState.focusGroup(worktreeId, activeTab.groupId)
    }
    if (activeTab.contentType === 'agent-session') {
      requestNativeChatComposerFocus(activeTab.id)
    }
    return true
  }
  // Our own openBotHome clears the remembered click via onWorkspaceActivation; preserve hand-off.
  const handedOff =
    opened && hadPending && readSharedBotPendingOpen() === null && options?.current?.() === false
  const handoffRevision = readSharedBotPendingOpenRevision()
  return openBotHomeTab(
    bot,
    handedOff
      ? {
          ...options,
          current: () =>
            readSharedBotPendingOpen() === null &&
            readSharedBotPendingOpenRevision() === handoffRevision
        }
      : options
  )
}

/**
 * The bot's page on its Home tab, whatever tab was last open there. False when its home can't open yet.
 * `draft` is added to Home's unsent message, never sent, and its composer takes focus.
 */
export async function openBotHomeTab(bot: Bot, options?: BotHomeOpenOptions): Promise<boolean> {
  // A shared agent its host hasn't listed yet has no home to open: it opens once listed.
  if (isSharedBotPlaceholder(bot)) {
    const open = (listed: Bot, current: () => boolean): Promise<boolean> =>
      openBotHomeTab(listed, {
        ...options,
        current: () => current() && options?.current?.() !== false
      })
    if (options?.requireHome) {
      const result = Promise.withResolvers<boolean>()
      return rememberSharedBotOpen(bot, open, result.resolve) ? result.promise : false
    }
    return rememberSharedBotOpen(bot, open)
  }
  cancelPendingBotThreadOpen()
  let sessionLookup: Promise<string | null> | undefined
  const readChatSessionId = (): Promise<string | null> =>
    (sessionLookup ??= openBotChat(bot, options?.rpc).catch((error: unknown) => {
      if (options?.rpc) {
        throw error
      }
      console.error('Failed to open the bot chat:', error)
      return null
    }))
  if (!isBotHomeTabOwnedLocally(bot)) {
    const confirmation = options?.requireHome ? new AbortController() : undefined
    const routingIntent = confirmation
      ? watchChatOpenIntent(undefined, () => confirmation.abort())
      : undefined
    const routingPickFence = confirmation
      ? watchChatOpenPickFence({
          worktreeId:
            useAppStore.getState().activeWorktreeId ?? folderWorkspaceKey(bot.folderWorkspaceId),
          sessionId: bot.chatSessionId ?? undefined,
          onSuperseded: () => confirmation.abort()
        })
      : undefined
    try {
      const routed = await routeBotHomeTabToOwner(
        bot,
        async () => {
          const sessionId = await readChatSessionId()
          routingPickFence?.setSessionId(sessionId)
          return sessionId
        },
        () =>
          options?.current?.() !== false &&
          !routingIntent?.moved() &&
          routingPickFence?.stillWanted() !== false,
        { draft: options?.draft, confirmation: confirmation?.signal }
      )
      if (routed !== null) {
        return routed
      }
    } finally {
      routingPickFence?.stop()
      routingIntent?.stop()
    }
  }
  const intent = watchChatOpenIntent()
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  let callerCurrentActive = true
  const callerCurrent = (): boolean =>
    callerCurrentActive ? options?.current?.() !== false : readSharedBotPendingOpen() === null
  const openHomeNow = (): boolean => {
    const before = callerCurrent()
    const opened = intent.navigate(() => openBotHome(bot))
    // Opening a pending shared agent's real Home ends its remembered-click state via
    // onWorkspaceActivation; that hand-off itself is not a superseding navigation.
    if (opened && before && !callerCurrent()) {
      callerCurrentActive = false
    }
    return opened
  }
  const shared = sharedBotHostOf(bot.hostId) !== null
  // Switch to the bot's page and known Home tab right away when its home is already in the catalog,
  // so a slow or offline paired host never stalls the click or flashes a stale thread tab.
  let homeOpened = false
  let activatedSessionId: string | null = null
  if (callerCurrent() && useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
    homeOpened = openHomeNow()
    const knownSessionId = bot.chatSessionId
    if (
      homeOpened &&
      !shared &&
      knownSessionId &&
      intent.navigate(() =>
        activateStructuredAgentSessionById({ worktreeId, sessionId: knownSessionId })
      )
    ) {
      activatedSessionId = knownSessionId
    }
  }
  const pickFence = watchChatOpenPickFence({ worktreeId })
  const stillWanted = (sessionId?: string | null): boolean =>
    callerCurrent() && !intent.moved() && pickFence.stillWanted(sessionId)
  // Home exists before the page opens, so the page lands on it rather than on a new terminal. The
  // host decides whose: a shared agent's opens this account's own Home there.
  try {
    const chatSessionId = await readChatSessionId()
    if (options?.requireHome && !chatSessionId) {
      // The early workspace switch isn't proof that Home is shown. The catalog can already
      // know the exact Home even when this open's host lookup did not return a session.
      const cachedBot = readHostBots(bot.hostId).find((entry) => entry.id === bot.id) ?? bot
      const cachedHomeId = cachedBot.chatSessionId
      pickFence.setSessionId(cachedHomeId)
      const state = useAppStore.getState()
      const active = selectActiveTabForWorktree(state, worktreeId)
      return (
        homeOpened &&
        cachedHomeId !== null &&
        stillWanted(cachedHomeId) &&
        state.activeWorktreeId === worktreeId &&
        active?.contentType === 'agent-session' &&
        active.entityId === cachedHomeId &&
        isTabOwnedByThisWindow(worktreeId, active.id, bot.hostId)
      )
    }
    pickFence.setSessionId(chatSessionId)
    if (!stillWanted(chatSessionId)) {
      return false
    }
    if (!homeOpened) {
      // The home must be in the catalog before it can open.
      await useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
      })
      if (!stillWanted(chatSessionId) || !openHomeNow()) {
        return false
      }
    }
    if (chatSessionId) {
      // An open Home switches here; one not in this window yet opens when the host's activation
      // arrives, which a shared agent's host sends to this window alone.
      if (shared) {
        pickFence.stop()
        intent.stop()
        // Only a teammate's shared agent opens this way, so its reveal graph loads on demand.
        const { openSharedBotChat } = await loadChunkWithRetry(
          () => import('./agent-session/open/shared-bot-chat-open'),
          { reloadKey: 'shared-bot-chat-open' }
        )
        if (
          !(await openSharedBotChat(bot, worktreeId, chatSessionId, {
            current: callerCurrent
          }))
        ) {
          return false
        }
      } else if (
        chatSessionId !== activatedSessionId &&
        !intent.navigate(() =>
          activateStructuredAgentSessionById({ worktreeId, sessionId: chatSessionId })
        )
      ) {
        pickFence.resetBaseline()
        await activateStructuredAgentSessionTabOnOwner(worktreeId, chatSessionId)
        if (!stillWanted(chatSessionId)) {
          return false
        }
      }
      if (options?.draft) {
        appendNativeChatDraftCache(
          structuredAgentSessionDraftScopeKey(chatSessionId),
          options.draft
        )
        // The draft lands once, here: the cache reaches a mounted composer and seeds one that mounts
        // later. The focus request after the activation only puts the caret after it, adding nothing.
        requestNativeChatComposerFocus(structuredAgentSessionTabId(chatSessionId), {
          revealDraft: true
        })
      }
    }
    return true
  } finally {
    pickFence.stop()
    intent.stop()
  }
}

/** Reads the host's list first when nothing has loaded it yet. False for no such bot. */
export async function openBotHomeTabById(ref: BotRef): Promise<boolean> {
  const find = (): Bot | undefined => readHostBots(ref.hostId).find((bot) => bot.id === ref.id)
  if (!find()) {
    await refreshBotHost(ref.hostId)
  }
  const bot = find()
  return bot ? openBotHomeTab(bot) : false
}
