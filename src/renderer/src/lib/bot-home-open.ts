import { paletteChatId } from '@/lib/workspace/search/palette/palette-chat-id'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen, watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import {
  readChatOpenView,
  watchChatOpenPickFence
} from './agent-session/open/chat-open-still-wanted'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  dialSharedBotHostNow,
  sharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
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
import { waitForShownTerminalPane } from './workspace/activation/shown-terminal-pane'
import { selectWorkspaceShown } from './workspace/creation/worktree-creation-surface'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import type { WorkspaceActivationOutcome } from './workspace/activation/worktree-activation-outcome'
import {
  isTabOwnedByThisWindow,
  routeWorkspaceSelectionToOwner
} from './workspace/ownership/window-ownership-client'
import {
  isBotHomeOnlyHere,
  isBotHomeTabOwnedLocally,
  isFromOwnerRouting,
  routeBotHomeTabToOwner
} from './workspace/ownership/route-bot-open'

// Only a teammate's shared agent opens this way, so its reveal graph loads on demand.
const importSharedBotOpener = () => import('./agent-session/open/shared-bot-chat-open')

/** Keeps the bot's Chat, its Home tab, or creates one if it has none that still fits. */
export async function openBotChat(bot: BotRef, rpc?: BotHomeOpenOptions['rpc']): Promise<string> {
  const { sessionId } = await callBotRpc(bot, 'bots.chat.open', { botId: bot.id }, rpc)
  await refreshBotHost(bot.hostId)
  return sessionId
}

const activateBotHome = (bot: Bot): WorkspaceActivationOutcome =>
  activateAndRevealFolderWorkspaceWithOutcome(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    // Its surface is this account's Home chat, which BotHomeChat opens on the page: never a seeded terminal.
    providesInitialSurface: true,
    ...(isFromOwnerRouting() ? { fromOwnerRouting: true } : {})
  })

/** False when the home is not in the catalog (or not reachable) yet. `onNotified`: the activation has
 *  already told the person why. */
export function openBotHome(bot: Bot, onNotified?: () => void): boolean {
  const outcome = activateBotHome(bot)
  if ('refused' in outcome && outcome.refused.failureNotified) {
    onNotified?.()
  }
  return 'opened' in outcome
}

/** The activation already said why, and trying the same folder again would only say it twice. */
const isPathBlocked = (outcome: WorkspaceActivationOutcome): boolean =>
  'refused' in outcome && outcome.refused.reason === 'path-blocked'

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

/** The chat `openBotWorkspace` would show, as Cmd+K names it; null where another window decides. */
export function chatOpenedByBot(bot: Bot): string | null {
  const state = useAppStore.getState()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  if (!isBotHomeOnlyHere(bot) || !state.getKnownWorktreeById(home, bot.hostId)) {
    return null
  }
  const tab = selectLocalActiveTabForWorktree(state, home, bot.hostId)
  const chat = tab ? tab.entityId : bot.chatSessionId
  return chat && paletteChatId(bot.hostId, chat)
}

/**
 * Opens the bot's workspace on its last active tab, falling back to Home only when the workspace
 * isn't in the catalog yet or has no live active tab.
 */
export async function openBotWorkspace(
  bot: Bot,
  options?: Omit<BotHomeOpenOptions, 'draft'>
): Promise<boolean> {
  dialSharedBotHostNow(bot.hostId)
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
  const outcome = useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)
    ? activateBotHome(bot)
    : null
  if (outcome && isPathBlocked(outcome)) {
    options?.onQuietStop?.()
    return false
  }
  const opened = outcome !== null && 'opened' in outcome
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

async function activateMissingHomeTab(
  worktreeId: string,
  sessionId: string,
  requireChat?: boolean
): Promise<boolean> {
  await activateStructuredAgentSessionTabOnOwner(worktreeId, sessionId)
  if (!requireChat) {
    return true
  }
  // 宿主确认接收时，当前窗口可能还没有显示主聊天。
  const shown = await waitForShownTerminalPane({
    worktreeId,
    tabId: structuredAgentSessionTabId(sessionId),
    leafId: null
  })
  const state = useAppStore.getState()
  return (
    shown &&
    selectWorkspaceShown(state, worktreeId) &&
    readChatOpenView(state).focusedSessionId === sessionId
  )
}

/**
 * The bot's page on its Home tab, whatever tab was last open there. False when its home can't open yet.
 * `draft` is added to Home's unsent message, never sent, and its composer takes focus.
 */
export async function openBotHomeTab(bot: Bot, options?: BotHomeOpenOptions): Promise<boolean> {
  dialSharedBotHostNow(bot.hostId)
  // A shared agent its host hasn't listed yet has no home to open: it opens once listed.
  if (isSharedBotPlaceholder(bot)) {
    return rememberSharedBotOpen(bot, (listed, current) =>
      openBotHomeTab(listed, { ...options, current })
    )
  }
  cancelPendingBotThreadOpen()
  let activatedSessionId: string | null = null
  const readChatSessionId = (): Promise<string | null> =>
    openBotChat(bot, options?.rpc).catch((error: unknown) => {
      if (options?.rpc || (options?.requireChat && !activatedSessionId)) {
        throw error
      }
      console.error('Failed to open the bot chat:', error)
      return null
    })
  if (!isBotHomeTabOwnedLocally(bot)) {
    const pending = options?.requireChat ? watchChatOpenIntent() : undefined
    const current = () => !pending?.moved() && options?.current?.() !== false
    try {
      const routed = await routeBotHomeTabToOwner(bot, readChatSessionId, current, {
        requireChat: options?.requireChat,
        draft: options?.draft
      })
      if (routed !== null) {
        return routed && (!pending || current())
      }
    } finally {
      pending?.stop()
    }
  }
  const intent = watchChatOpenIntent()
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  let callerCurrentActive = true
  const callerCurrent = (): boolean =>
    callerCurrentActive ? options?.current?.() !== false : readSharedBotPendingOpen() === null
  let pathBlocked = false
  const openHomeNow = (): boolean => {
    const before = callerCurrent()
    const outcome = intent.navigate(() => activateBotHome(bot))
    const opened = 'opened' in outcome
    pathBlocked = isPathBlocked(outcome)
    // Opening a pending shared agent's real Home ends its remembered-click state via
    // onWorkspaceActivation; that hand-off itself is not a superseding navigation.
    if (opened && before && !callerCurrent()) {
      callerCurrentActive = false
    }
    return opened
  }
  const stopQuietly = (): false => {
    options?.onQuietStop?.()
    return false
  }
  const shared = sharedBotHostOf(bot.hostId) !== null
  // Switch to the bot's page and known Home tab right away when its home is already in the catalog,
  // so a slow or offline paired host never stalls the click or flashes a stale thread tab.
  let homeOpened = false
  if (callerCurrent() && useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
    homeOpened = openHomeNow()
    if (pathBlocked) {
      intent.stop()
      return stopQuietly()
    }
    const current = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
    const knownSessionId = (current && current.updatedAt > bot.updatedAt ? current : bot)
      .chatSessionId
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
  if (shared) {
    // Loads while the host answers, so the open below rarely waits; a failure is retried there.
    void importSharedBotOpener().catch(() => undefined)
  }
  const pickFence = watchChatOpenPickFence({ worktreeId })
  const stillWanted = (sessionId?: string | null): boolean =>
    callerCurrent() && !intent.moved() && pickFence.stillWanted(sessionId)
  // Home exists before the page opens, so the page lands on it rather than on a new terminal. The
  // host decides whose: a shared agent's opens this account's own Home there.
  try {
    const chatSessionId = await readChatSessionId()
    pickFence.setSessionId(chatSessionId)
    if (!stillWanted(chatSessionId)) {
      return stopQuietly()
    }
    if (!homeOpened) {
      // The home must be in the catalog before it can open.
      await useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
      })
      if (!stillWanted(chatSessionId)) {
        return stopQuietly()
      }
      if (!openHomeNow()) {
        return pathBlocked ? stopQuietly() : false
      }
    }
    if (chatSessionId) {
      // An open Home switches here; one not in this window yet opens when the host's activation
      // arrives, which a shared agent's host sends to this window alone.
      if (shared) {
        const opener = await loadChunkWithRetry(importSharedBotOpener, {
          reloadKey: 'shared-bot-chat-open',
          canRecover: () => stillWanted(chatSessionId)
        }).catch((error: unknown) => {
          if (stillWanted(chatSessionId)) {
            throw error
          }
          return null
        })
        // A pick made while that loaded wins over Home.
        if (!opener || !stillWanted(chatSessionId)) {
          return stopQuietly()
        }
        // The opener watches the rest of the way itself.
        pickFence.stop()
        intent.stop()
        if (
          !(await opener.openSharedBotChat(bot, worktreeId, chatSessionId, {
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
        const shown = await activateMissingHomeTab(worktreeId, chatSessionId, options?.requireChat)
        if (!shown || !stillWanted(chatSessionId)) {
          return stopQuietly()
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
