import type { Bot } from '../../../../../shared/bot-types'
import { BOT_HOME_NAME } from '../../../../../shared/bots/chats/bot-home-of'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/work/workspace-agent-resolution'
import { getAgentRowConversationName } from '../../../../../shared/agent-status/presentation/agent-row-conversation-name'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { DASHBOARD_MAX_LABEL_LENGTH } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { resolveAgentRowPaneLiveTitle } from '../rows/agent-row-pane-live-title'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AppState } from '@/store/types'

export type DashboardChatLabels = {
  chatNames: StructuredChatTabNames
  dashboardBots?: readonly Bot[]
}

export function rowTask(row: DashboardAgentRow): string {
  return (row.entry.orchestration?.taskTitle ?? '').trim() || (row.entry.prompt ?? '').trim()
}

export function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Bound untrusted terminal names and titles before snapshot validation can drop their cards. */
export function boundedLabel(value: string): string {
  return sliceAtCodeUnitLimit(value, DASHBOARD_MAX_LABEL_LENGTH)
}

export function boundedLabelOrUndefined(value: string | undefined): string | undefined {
  return value === undefined ? undefined : boundedLabel(value)
}

/** The live title each card's tab had when read; undefined when its row's own title was used. */
export type ShownTabTitles = Map<string, string | undefined>

/** Match useAgentRowConversationName so sidebar and board name the same agent identically. */
export function rowConversationName(
  row: DashboardAgentRow,
  generatedTitlesEnabled: boolean,
  layout: TerminalLayoutSnapshot | undefined,
  paneTitles: Record<number, string> | undefined,
  names: StructuredChatTabNames,
  tabs: AppState['unifiedTabsByWorktree'] | undefined,
  /** Collects the live tab titles read, so the caller knows which later changes matter. */
  shownTabTitles?: ShownTabTitles,
  bots?: readonly Bot[]
): string | undefined {
  const parentPaneKey = row.entry.orchestration?.parentPaneKey
  // Why: a child row rendered on its parent's tab does not own that tab's name.
  if (
    row.rowSource === 'subagent' ||
    (row.lineage?.depth === 1 &&
      parentPaneKey !== undefined &&
      parsePaneKey(parentPaneKey)?.tabId === row.tab.id)
  ) {
    return undefined
  }
  const chat = structuredChatTabById(tabs, row.tab.worktreeId, row.tab.id)
  if (chat) {
    const title = projectedStructuredChatTabName(chat, names)
    const owner = names.get(chat)?.owner ?? chat.executionHostId
    if (title === BOT_HOME_NAME && owner && bots) {
      const home = resolveWorkspaceAgent(bots, chat.worktreeId, owner)
      if (home?.homeSessionId === chat.entityId) {
        return `${home.agent.name} · ${title}`
      }
    }
    return title
  }
  const paneLiveTitle = resolveAgentRowPaneLiveTitle(
    layout,
    paneTitles,
    parsePaneKey(row.paneKey)?.leafId,
    row.runtimePaneId
  )
  let tab = row.tab
  // A split pane never takes the tab's title, which follows whichever pane is focused.
  if (paneLiveTitle === undefined) {
    const liveTitle = getAppLiveTabTitleStore()?.terminalTitles.get(tab.id)
    shownTabTitles?.set(tab.id, liveTitle)
    tab = liveTitle === undefined ? tab : { ...tab, title: liveTitle }
  }
  return (
    getAgentRowConversationName(
      tab,
      row.agentType,
      generatedTitlesEnabled,
      paneLiveTitle,
      row.entry.providerSession?.id
    ) ?? undefined
  )
}
