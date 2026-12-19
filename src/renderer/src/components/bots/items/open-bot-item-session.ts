import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import {
  observeActiveChatOpen,
  cancelPendingChatOpen,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { findStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  hasWorktreeSleepIntent,
  isWorktreeSleepTearingDown
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import { useAppStore } from '@/store/index'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  clientItemPane,
  itemTabChanged,
  confirmItemSession,
  itemPaneSleeping,
  itemLeafLive
} from './confirm-item-session'

// Only select mounted surfaces. History reveal republishes closed tabs, and workspace reveal
// resumes sleeping sessions. Neither is appropriate for a shortcut to an already open pane.
function selectOpenPane(bot: Bot, result: AgentShowResult): boolean {
  const state = useAppStore.getState()
  if (!result.openPane) {
    return false
  }
  const openPane = clientItemPane(result.openPane, bot.hostId)
  const { worktreeId, paneKey } = openPane
  const slept = hasWorktreeSleepIntent(worktreeId)
  if (
    // The host already refused a slept chat; one woken by a message can sit in a slept workspace.
    (slept && (result.kind !== 'chat' || isWorktreeSleepTearingDown(worktreeId))) ||
    itemPaneSleeping(state.sleepingAgentSessionsByPaneKey, openPane) ||
    state.terminalPaneStartsByPaneKey[paneKey]?.status === 'sleeping' ||
    state.agentStatusByPaneKey.get(paneKey)?.paneSleep
  ) {
    return false
  }
  const sessionId = chatPaneKeySessionId(paneKey)
  const pane = parsePaneKey(paneKey)
  const chat =
    result.kind === 'chat' && sessionId
      ? findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
          workspaceId: worktreeId,
          sessionId,
          target: botTarget(bot)
        })
      : null
  if (
    chat &&
    state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) =>
        tab.id !== chat.id && tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
  ) {
    return false
  }
  const terminal =
    result.kind === 'terminal' &&
    !sessionId &&
    pane &&
    getKnownExecutionHostIdForWorktree(state, worktreeId) === bot.hostId &&
    state.tabsByWorktree[worktreeId]?.some((tab) => tab.id === pane.tabId) &&
    itemLeafLive(
      state.ptyIdsByTabId[pane.tabId],
      state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId,
      pane.leafId,
      openPane.ptyId
    ) &&
    collectLeafIds(state.terminalLayoutsByTabId[pane.tabId]?.root).includes(pane.leafId)
      ? pane
      : null
  const tabId = chat?.id ?? terminal?.tabId
  if (
    !tabId ||
    !isTabOwnedByThisWindow(worktreeId, tabId, bot.hostId) ||
    // Opening a slept workspace wakes it, so its dead terminals must remount as on any open.
    !state.setActiveWorktree(worktreeId, bot.hostId, { skipActivationSpawn: !slept })
  ) {
    return false
  }
  state.setActiveView('terminal')
  if (chat) {
    state.focusGroup(worktreeId, chat.groupId)
    state.activateTab(chat.id, { worktreeId })
    state.setActiveTabType('agent-session', worktreeId)
    requestNativeChatComposerFocus(chat.id)
  } else if (terminal) {
    activateTabAndFocusPane(terminal.tabId, terminal.leafId, { flashFocusedPane: true })
  }
  return true
}

export async function openBotItemSession(bot: Bot, address: string, opened: (() => void) | null) {
  if (bot.shareViewer) {
    return
  }
  const intent = watchChatOpenIntent()
  const initial = useAppStore.getState()
  const workspace = initial.activeWorktreeId
  const changed = workspace
    ? itemTabChanged(
        initial.activeGroupIdByWorktree[workspace] ?? null,
        initial.groupsByWorktree[workspace]
      )
    : null
  const stop = observeActiveChatOpen((state) => {
    if (workspace && changed?.(state.groupsByWorktree[workspace])) {
      cancelPendingChatOpen()
    }
  })
  try {
    const result = await confirmItemSession(
      () => callBotRpc<AgentShowResult>(bot, 'agent.show', { id: address, locateOnly: true }),
      intent.moved
    )
    if (intent.moved()) {
      return
    }
    if (result && intent.navigate(() => selectOpenPane(bot, result))) {
      opened?.()
      return
    }
    toast.info(
      translate(
        'bots.items.link.sessionUnavailable',
        'No single open session found on this computer. It may be closed or asleep.'
      )
    )
  } finally {
    stop()
    intent.stop()
  }
}
