import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { focusOpenSessionInTwinRow } from '@/lib/agent-session/open/twin-row-session-focus'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { targetBotChatLatest } from '@/lib/agent-session/open/bot-link-item-target'
import { botTarget, callBotRpc, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  isBotHomeTabOwnedLocally,
  isFromOwnerRouting,
  routeBotChatToOwner
} from '@/lib/workspace/ownership/route-bot-open'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import { translate } from '@/i18n/i18n'
import {
  cancelPendingChatOpen,
  watchChatOpenIntent,
  type ChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { revealWorkerPane } from '@/lib/open-orchestration-worker'
import { revealAgentPaneUntilShown } from '@/lib/workspace/activation/reveal-agent-pane'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import {
  isTabOwnedByThisWindow,
  splitWindowsElsewhere,
  workspaceRefForRenderer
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
import {
  chatPaneKeySessionId,
  structuredAgentSessionPaneLeaf,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { BotRpcResults } from '#shared/rpc-contract/bots-rpc-results'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { openAgentSessionHistoryModal } from '../../right-sidebar/ai-vault/panel/agent-session-history-modal'
import { openBotAutomation } from '../automations/bot-automation-open'
import { openWorkspaceHomeChatRow, resolveWorkspaceAction } from '../work/workspace-agent-target'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** A bot's home as the catalog stamps it: on the host that listed the bot, not only this computer. */
type BotHome = Pick<Bot, 'folderWorkspaceId'> & BotOnHost
type BotChat = string | (BotRpcResults['bots.session.start'] & { bestEffort?: true })

/** Why the open stopped, as the toast's one body line: the Home lives on the bot's host. */
function homeDidNotLoad(): string {
  return translate('bots.chatOpen.homeDidNotLoad', "Bot's Home didn't load.")
}

function admitHome(bot: BotHome): ReturnType<typeof activateAndRevealFolderWorkspaceWithOutcome> {
  return activateAndRevealFolderWorkspaceWithOutcome(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    ...(isFromOwnerRouting() ? { fromOwnerRouting: true } : {})
  })
}

/** A server bot's chat tabs reach this window only through its home's workspace stream, so the
 *  home opens here first, as a Slack link's does. This computer's bots publish their tabs directly.
 *  `notified`: the refusal already told the user why (a blocked folder path). `stale`: the user
 *  moved to another workspace since asking, so the window stays where they put it. */
async function admitServerBotHome(
  bot: BotHome,
  intent: ChatOpenIntent
): Promise<'opened' | 'refused' | 'notified' | 'stale'> {
  if (intent.moved()) {
    return 'stale'
  }
  if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
    return 'opened'
  }
  let outcome = admitHome(bot)
  if ('refused' in outcome && outcome.refused.reason === 'workspace-missing') {
    // The home must be in the catalog before it can open; a failed read leaves it refused.
    try {
      await useAppStore
        .getState()
        .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
    } catch {
      /* Reported below as a home that did not open, with Retry. */
    }
    if (intent.moved()) {
      return 'stale'
    }
    outcome = admitHome(bot)
  }
  return 'opened' in outcome ? 'opened' : outcome.refused.failureNotified ? 'notified' : 'refused'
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
  requireChat = false
): Promise<boolean> {
  const { sessionId, tabGroupId, bestEffort } =
    typeof chat === 'string' ? { sessionId: chat } : chat
  const retry = (): Promise<boolean> =>
    openBotChatTab(bot, tabGroupId ? { sessionId, tabGroupId, bestEffort: true } : sessionId)
  if (signal?.aborted || intent.moved()) {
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
    const delivery =
      botId &&
      routeBotChatToOwner(
        { id: botId, hostId: bot.hostId, folderWorkspaceId: bot.folderWorkspaceId },
        sessionId,
        { requireChat, signal }
      )
    if (delivery) {
      try {
        const opened = await delivery
        return opened && !signal?.aborted && !intent.moved()
      } finally {
        intent.stop()
      }
    }
    if (
      !intent.moved() &&
      focusOpenSessionInTwinRow(folderWorkspaceKey(bot.folderWorkspaceId), sessionId)
    ) {
      intent.stop()
      return true
    }
  }
  if (isBotGroupMemberSession(sessionId)) {
    const moved = intent.moved()
    intent.stop()
    if (moved) {
      return false
    }
    return activateAiVaultStructuredSession(
      { structuredSession: { sessionId, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) } },
      { retry, deps: sessionOpenDeps(signal, undefined, requireChat) },
      botTarget(bot)
    )
  }
  // The home switch below is this open's own move; nothing past it is watched.
  const home = await admitServerBotHome(
    bot,
    signal ? { ...intent, moved: () => signal.aborted || intent.moved() } : intent
  ).finally(intent.stop)
  if (home !== 'opened') {
    if (home === 'refused') {
      showChatOpenUnavailable({
        message: homeDidNotLoad(),
        retry: () => void openBotChatTab(bot, chat).catch(() => {})
      })
    }
    return false
  }
  // A thread link opened since the click is newer; this open would cancel it, so it yields.
  if (signal?.aborted || intent.linkOpened()) {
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
  return activateAiVaultStructuredSession(
    { structuredSession: { sessionId, workspaceId } },
    { retry, deps: sessionOpenDeps(signal, placement, requireChat) },
    target
  )
}

export async function openReviewedBotChat(
  bot: Bot,
  sessionId: string,
  signal?: AbortSignal,
  requireChat = false
): Promise<boolean> {
  const opened = await openBotChatTab(bot, sessionId, undefined, signal, requireChat)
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
  onError: (error: unknown) => void,
  onOpened?: () => void
): void {
  const intent = clickBotOpen()
  void start()
    .then((chat) => openBotChatTab(bot, chat, intent, undefined, !!onOpened))
    .then((opened) => {
      if (opened) {
        onOpened?.()
      }
    })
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
  void showBotSession(bot, sessionId, workspaceId)
}

async function showBotSession(
  bot: Bot | (BotHome & BotRef),
  sessionId: string,
  workspaceId?: string,
  options?: { requireChat: boolean }
): Promise<boolean> {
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
    return true
  }
  if (!teammate) {
    const agent = resolved?.agent ?? bot
    // 需要确认的跨窗打开由接收方标记已读，普通跳转沿用原路径。
    const markHere =
      !options?.requireChat ||
      isBotGroupMemberSession(sessionId) ||
      isBotHomeTabOwnedLocally({ ...agent, chatSessionId: sessionId })
    const opened = await openBotChatTab(
      agent,
      sessionId,
      undefined,
      undefined,
      options?.requireChat
    )
    if (opened && markHere) {
      void markSeen(agent, [sessionId])
    }
    return opened
  }
  if (!teammate.target) {
    return false
  }
  return activateAiVaultStructuredSession(
    { structuredSession: { sessionId, workspaceId: teammate.workspaceId } },
    undefined,
    teammate.activationTarget
  )
}

function watchRunOpen() {
  const intent = watchChatOpenIntent()
  const stop = () => {
    window.removeEventListener('keydown', stop, true)
    window.removeEventListener('pointerdown', stop, true)
    intent.stop()
  }
  window.addEventListener('keydown', stop, true)
  window.addEventListener('pointerdown', stop, true)
  return { moved: intent.moved, stop }
}

async function openTerminalRun(
  bot: Bot,
  run: NonNullable<BotChatTreeChat['run']>
): Promise<boolean> {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const details = () => {
    openBotAutomation(bot.hostId, run.automationId, run.runId)
    return true
  }
  const { worktreeId } = run
  const pane = parsePaneKey(run.paneKey ?? '')
  if (!pane || !worktreeId) {
    return details()
  }
  return openAgentTarget(worktreeId, pane, bot.hostId, details)
}

export function openTaskWorkerPane(
  worktreeId: string,
  paneKey: string | null,
  hostId?: `runtime:${string}`
): boolean | Promise<boolean> {
  // 聊天地址跟随会话，只有终端使用镜像标签和分屏布局。
  const sessionId = paneKey && chatPaneKeySessionId(paneKey)
  const pane = sessionId
    ? {
        tabId: structuredAgentSessionHostTabId(sessionId),
        leafId: structuredAgentSessionPaneLeaf(sessionId)
      }
    : paneKey && parsePaneKey(paneKey)
  if (!pane) {
    return revealWorkerPane(worktreeId, paneKey, hostId)
  }
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  return openAgentTarget(worktreeId, pane, hostId ?? LOCAL_EXECUTION_HOST_ID)
}

async function openAgentTarget(
  worktreeId: string,
  pane: { tabId: string; leafId: string },
  hostId: BotOnHost['hostId'],
  details?: () => boolean
): Promise<boolean> {
  const state = useAppStore.getState()
  const host = parseExecutionHostId(hostId)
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
  const chat = isStructuredAgentSessionHostTabId(pane.tabId)
  const mirror = chat ? pane.tabId : toWebTerminalSurfaceTabId(pane.tabId)
  const tabId =
    !chat &&
    environmentId &&
    (isServerFrameDrawnWorkspace(environmentId, worktreeId) ||
      hasTab(mirror) ||
      splitWindowsElsewhere(worktreeId, ownerHostId).some(({ tabIds }) => tabIds.includes(mirror)))
      ? mirror
      : pane.tabId
  const target = { worktreeId, tabId, leafId: chat ? null : pane.leafId, executionHostId }
  const ownedHere = isTabOwnedByThisWindow(worktreeId, tabId, ownerHostId)
  if (!ownedHere && typeof window !== 'undefined' && window.api?.ownership?.select) {
    const intent = watchRunOpen()
    try {
      const ref = workspaceRefForRenderer(worktreeId, ownerHostId)
      const result = await window.api.ownership.select(ref, {
        focus: true,
        tabId,
        terminalLeafId: pane.leafId
      })
      return result.ok && !intent.moved()
    } catch (error: unknown) {
      console.warn('[bots] Failed to select the agent pane in its owner window:', error)
      return false
    } finally {
      intent.stop()
    }
  }
  if (!details) {
    return ownedHere && revealAgentPaneUntilShown(target)
  }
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
    return true
  }
  // Only a tab_not_found reply can open the run record, and never after further input.
  const intent = watchRunOpen()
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
      return details()
    }
    return outcome === 'applied' && !intent.moved()
  } finally {
    intent.stop()
  }
}

/** Opens a chat row from the Chats panel inside `workspaceId` (defaulting to the agent's Home). */
export async function openWorkspaceChatRow(
  bot: Bot,
  chat: BotChatTreeChat,
  workspaceId?: string,
  options?: { requireChat: boolean }
): Promise<boolean> {
  const { run } = chat
  if (run) {
    return openTerminalRun(bot, run)
  }
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  if (chat.closed) {
    openAgentSessionHistoryModal({
      workspace: { worktreeId: resolved.workspaceId },
      chatTabId: structuredAgentSessionTabId(chat.chatId),
      initialQuery: '',
      alongside: true
    })
    return true
  }
  if (chat.origin === 'home') {
    return openWorkspaceHomeChatRow(resolved.agent, chat.chatId, resolved.workspaceId)
  }
  return showBotSession(resolved.agent, chat.chatId, resolved.workspaceId, options)
}
