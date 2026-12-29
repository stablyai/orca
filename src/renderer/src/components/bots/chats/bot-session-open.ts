import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { focusOpenSessionInTwinRow } from '@/lib/agent-session/open/twin-row-session-focus'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { targetBotChatLatest } from '@/lib/agent-session/open/bot-link-item-target'
import { botTarget, callBotRpc, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { translate } from '@/i18n/i18n'
import {
  cancelPendingChatOpen,
  watchChatOpenIntent,
  type ChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import {
  isTabOwnedByThisWindow,
  splitWindowsElsewhere
} from '@/lib/workspace/ownership/window-ownership-client'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { activateWebRuntimeSessionTabWithOutcome } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { terminalLayoutContainsLeaf } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isServerFrameDrawnWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useAppStore } from '@/store'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotRpcResults } from '#shared/rpc-contract/bots-rpc-results'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { openAgentSessionHistoryModal } from '../../right-sidebar/ai-vault/panel/agent-session-history-modal'
import { openBotAutomation } from '../automations/bot-automation-open'
import { admitServerBotHome } from './bot-home-admission'
import { openWorkspaceHomeChatRow, resolveWorkspaceAction } from '../work/workspace-agent-target'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  cancelBotItemQuestionOpen,
  retireFailedQuestionReplacement,
  questionOwnershipUnavailable
} from '../items/opening/bot-item-question-chat-target'
import {
  botQuestionOpen,
  retryBotQuestionOpen,
  botQuestionFailureFeedback,
  settleBotQuestionOpen,
  type BotQuestionOpen
} from '../items/opening/bot-question-open'

/** A bot's home as the catalog stamps it: on the host that listed the bot, not only this computer. */
type BotHome = Pick<Bot, 'folderWorkspaceId'> & BotOnHost
type BotChat = string | (BotRpcResults['bots.session.start'] & { bestEffort?: true })

/** Why the open stopped, as the toast's one body line: the Home lives on the bot's host. */
function homeDidNotLoad(): string {
  return translate('bots.chatOpen.homeDidNotLoad', "Bot's Home didn't load.")
}

/** The user's click on a bot chat. A pending thread link yields to it now, as to any newer
 *  navigation, not once the Home step below has finished. */
function clickBotOpen(): ChatOpenIntent {
  cancelPendingBotThreadOpen()
  return watchChatOpenIntent()
}

/**
 * Opens one of the bot's chats as a focused tab, on the host that runs the bot. `intent` starts at the
 * user's click (a new chat's starts before the host made it); absent, the click is now. Retry is a
 * new click that repeats both steps for this same chat, so a home that failed to load gets another
 * try and nothing starts anew.
 */
export async function openBotChatTab(
  bot: BotHome,
  chat: BotChat,
  intent: ChatOpenIntent = clickBotOpen(),
  signal?: AbortSignal,
  question?: BotQuestionOpen
): Promise<boolean> {
  return settleBotQuestionOpen(
    question,
    openBotChatTabFromIntent(bot, chat, intent, signal, question)
  )
}

async function openBotChatTabFromIntent(
  bot: BotHome,
  chat: BotChat,
  intent: ChatOpenIntent,
  signal: AbortSignal | undefined,
  question: BotQuestionOpen | undefined
): Promise<boolean> {
  const { sessionId, tabGroupId, bestEffort } =
    typeof chat === 'string' ? { sessionId: chat } : chat
  if (signal?.aborted || (question && intent.moved())) {
    intent.stop()
    return false
  }
  // An open the user has moved on from must not end the question they moved on to.
  if (!question && !intent.moved()) {
    cancelBotItemQuestionOpen()
  }
  const {
    current,
    owned: questionOwned,
    finish,
    options: questionOptions,
    twinOptions,
    deps: questionDeps
  } = botQuestionOpen(bot, sessionId, question)
  const retryWith = (again: BotChat): ReturnType<typeof retryBotQuestionOpen> =>
    retryBotQuestionOpen(question, (next) => openBotChatTab(bot, again, undefined, undefined, next))
  const { retry, allowRetry } = retryWith(
    tabGroupId ? { sessionId, tabGroupId, bestEffort: true } : sessionId
  )
  if (!current()) {
    intent.stop()
    return false
  }
  if (question && isBotGroupMemberSession(sessionId)) {
    intent.stop()
    return false
  }
  if (!isBotGroupMemberSession(sessionId)) {
    const botId =
      'id' in bot && typeof bot.id === 'string'
        ? bot.id
        : readHostBots(bot.hostId).find(
            (entry) => entry.folderWorkspaceId === bot.folderWorkspaceId
          )?.id
    if (question && !questionOwned()) {
      intent.stop()
      questionOwnershipUnavailable(question.requestId)
      return false
    }
    if (
      !question &&
      botId &&
      routeBotOpen(
        { id: botId, hostId: bot.hostId, folderWorkspaceId: bot.folderWorkspaceId },
        { kind: 'chat', sessionId }
      )
    ) {
      intent.stop()
      return true
    }
    if (
      !intent.moved() &&
      focusOpenSessionInTwinRow(folderWorkspaceKey(bot.folderWorkspaceId), sessionId, twinOptions)
    ) {
      intent.stop()
      return finish(true)
    }
  }
  if (isBotGroupMemberSession(sessionId)) {
    const moved = intent.moved()
    intent.stop()
    if (moved) {
      return false
    }
    return finish(
      await activateAiVaultStructuredSession(
        {
          structuredSession: { sessionId, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
        },
        { retry, deps: sessionOpenDeps(signal) },
        botTarget(bot)
      )
    )
  }
  // The home switch below is this open's own move; nothing past it is watched.
  const home = await admitServerBotHome(bot, {
    ...intent,
    moved: () => !!signal?.aborted || !current() || intent.moved()
  }).finally(intent.stop)
  if (home !== 'stale' && question && current() && !questionOwned()) {
    questionOwnershipUnavailable(question.requestId)
    return false
  }
  if (home !== 'opened') {
    if (home === 'refused') {
      if (question) {
        if (!current() || signal?.aborted || intent.linkOpened()) {
          return false
        }
        retireFailedQuestionReplacement(question.requestId)
        if (!current()) {
          return false
        }
      }
      const refused = retryWith(chat)
      refused.allowRetry()
      showChatOpenUnavailable({
        message: homeDidNotLoad(),
        retry: () => void refused.retry().catch(() => {})
      })
    }
    return false
  }
  // A thread link opened since the click is newer; this open would cancel it, so it yields.
  if (signal?.aborted || intent.linkOpened() || !current()) {
    return false
  }
  if (question && !questionOwned()) {
    questionOwnershipUnavailable(question.requestId)
    return false
  }
  const target = botTarget(bot)
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const placement = tabGroupId
    ? {
        environmentId: runtimeTargetEnvironmentId(target),
        sessionId,
        worktreeId: workspaceId,
        tabPlacement: { groupId: tabGroupId, bestEffort }
      }
    : undefined
  const deps = questionDeps(signal) ?? sessionOpenDeps(signal, placement)
  return finish(
    await activateAiVaultStructuredSession(
      { structuredSession: { sessionId, workspaceId } },
      {
        retry,
        deps,
        feedback: botQuestionFailureFeedback(
          question,
          deps,
          current,
          questionOwned,
          () => !signal?.aborted && !intent.linkOpened(),
          allowRetry
        ),
        skipTwin: !!question,
        ...questionOptions
      },
      target
    )
  )
}

export async function openReviewedBotChat(
  bot: Bot,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const opened = await openBotChatTab(bot, sessionId, undefined, signal)
  if (opened && !signal?.aborted) {
    void markSeen(bot, [sessionId])
  }
  return opened
}

/** Starts a bot chat on its host from the user's click, then opens it here. A move to another
 *  workspace while the host starts it keeps the window where the user put it. */
export function startAndOpenBotChat(
  bot: BotHome,
  start: () => Promise<BotChat>,
  onError: (error: unknown) => void
): void {
  cancelBotItemQuestionOpen()
  const intent = clickBotOpen()
  void start()
    .then((chat) => openBotChatTab(bot, chat, intent))
    .catch(onError)
    .finally(intent.stop)
}

/** Opening a chat without a tab reveals it, which marks its thread seen; activating its open tab here
 *  doesn't, so this says so. An older host has no such method and keeps the thread new. */
export async function markSeen(bot: BotRef, sessionIds: string[]): Promise<void> {
  if (sessionIds.length > 0) {
    await callBotRpc(bot, 'bots.chats.seen', { sessionIds }).catch(() => undefined)
  }
}

/** The chat's tab when it is the one on screen, where activating it again would change nothing. */
function shownChatTab(workspaceId: string, sessionId: string): { id: string } | null {
  if (isBotGroupMemberSession(sessionId)) {
    return null
  }
  const state = useAppStore.getState()
  if (!selectWorkspaceShown(state, workspaceId)) {
    return null
  }
  const tab = selectFocusedChatTab(state, workspaceId)
  return tab?.entityId === sessionId ? tab : null
}

/** Opens one of the agent's chats as a focused tab in `workspaceId` (defaulting to the agent's Home).
 *  The chat already on screen goes to its newest output, its composer focused with the usual glow. */
export function openBotSession(bot: BotHome & BotRef, sessionId: string): void
export function openBotSession(bot: Bot, sessionId: string, workspaceId?: string): void
export function openBotSession(
  bot: Bot | (BotHome & BotRef),
  sessionId: string,
  workspaceId?: string
): void {
  cancelBotItemQuestionOpen()
  // Only a viewed teammate's workspace resolves elsewhere; any other open is the agent's own Home.
  const resolved = workspaceId && 'name' in bot ? resolveWorkspaceAction(bot, workspaceId) : null
  const teammate = resolved?.isOwnWorkspace === false ? resolved : null
  const shown = shownChatTab(
    resolved?.workspaceId ?? folderWorkspaceKey(bot.folderWorkspaceId),
    sessionId
  )
  if (shown) {
    cancelPendingBotThreadOpen()
    cancelPendingChatOpen()
    targetBotChatLatest(sessionId)
    requestNativeChatComposerFocus(shown.id, { revealDraft: true })
    return
  }
  if (!teammate) {
    const agent = resolved?.agent ?? bot
    void openBotChatTab(agent, sessionId).then((opened) =>
      opened ? markSeen(agent, [sessionId]) : undefined
    )
    return
  }
  if (!teammate.target) {
    return
  }
  void activateAiVaultStructuredSession(
    { structuredSession: { sessionId, workspaceId: teammate.workspaceId } },
    undefined,
    teammate.activationTarget
  )
}

async function openTerminalRun(bot: Bot, run: NonNullable<BotChatTreeChat['run']>): Promise<void> {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const details = () => openBotAutomation(bot.hostId, run.automationId, run.runId)
  const { worktreeId } = run
  const pane = parsePaneKey(run.paneKey ?? '')
  if (!pane || !worktreeId) {
    return details()
  }
  const state = useAppStore.getState()
  const host = parseExecutionHostId(bot.hostId)
  const executionHostId = host?.kind === 'runtime' ? host.id : null
  const ownerHostId = executionHostId ?? findKnownWorktreeById(state, worktreeId)?.hostId
  const environmentId =
    host?.kind === 'runtime'
      ? host.environmentId
      : runtimeEnvironmentIdOrLocalUnlessTwin(
          // A saved run belongs to its workspace, never the twin selected when it is clicked.
          state.activeWorktreeId === worktreeId && state.activeWorkspaceExecutionHostId
            ? { ...state, activeWorkspaceExecutionHostId: null }
            : state,
          worktreeId
        )
  const tabs = state.tabsByWorktree[worktreeId]
  const hasTab = (id: string) => tabs?.some((tab) => tab.id === id)
  const mirror = toWebTerminalSurfaceTabId(pane.tabId)
  const tabId =
    environmentId &&
    (isServerFrameDrawnWorkspace(environmentId, worktreeId) ||
      hasTab(mirror) ||
      splitWindowsElsewhere(worktreeId, ownerHostId).some(({ tabIds }) => tabIds.includes(mirror)))
      ? mirror
      : pane.tabId
  const target = { worktreeId, tabId, leafId: pane.leafId, executionHostId }
  const ownedHere = isTabOwnedByThisWindow(worktreeId, tabId, ownerHostId)
  if (!environmentId && ownedHere) {
    const root = state.terminalLayoutsByTabId[tabId]?.root
    if (!hasTab(tabId) || (root && !terminalLayoutContainsLeaf(root, pane.leafId))) {
      return details()
    }
  }
  if (!revealTerminalPane(target, { skipOwnerActivation: !!environmentId && ownedHere })) {
    return details()
  }
  if (!environmentId || !ownedHere) {
    return
  }
  // Only a tab_not_found reply can open the run record, and never after further input.
  const intent = watchChatOpenIntent()
  const stop = () => {
    window.removeEventListener('keydown', stop, true)
    window.removeEventListener('pointerdown', stop, true)
    intent.stop()
  }
  window.addEventListener('keydown', stop, true)
  window.addEventListener('pointerdown', stop, true)
  try {
    const before = useAppStore.getState()
    const { activeTabId, pendingAutomationRunNavigation } = before
    const revision = getRuntimeEnvironmentRevision(environmentId)
    const outcome = await activateWebRuntimeSessionTabWithOutcome({
      worktreeId,
      tabId,
      leafId: pane.leafId,
      environmentId,
      expectedPairingRevision: revision,
      expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(before, worktreeId)
    })
    const after = useAppStore.getState()
    if (
      outcome === 'unknown-tab' &&
      !intent.moved() &&
      getRuntimeEnvironmentRevision(environmentId) === revision &&
      activeTabId === after.activeTabId &&
      pendingAutomationRunNavigation === after.pendingAutomationRunNavigation
    ) {
      details()
    }
  } finally {
    stop()
  }
}

/** Opens a chat row from the Chats panel inside `workspaceId` (defaulting to the agent's Home). */
export function openWorkspaceChatRow(bot: Bot, chat: BotChatTreeChat, workspaceId?: string): void {
  const { run } = chat
  if (run) {
    void openTerminalRun(bot, run)
    return
  }
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  if (chat.closed) {
    openAgentSessionHistoryModal({
      workspace: { worktreeId: resolved.workspaceId },
      chatTabId: structuredAgentSessionTabId(chat.chatId),
      initialQuery: '',
      alongside: true
    })
  } else if (chat.origin === 'home') {
    void openWorkspaceHomeChatRow(resolved.agent, chat.chatId, resolved.workspaceId)
  } else {
    openBotSession(resolved.agent, chat.chatId, resolved.workspaceId)
  }
}
