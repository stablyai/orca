import { agentListPreview } from '../../agents/agent-list-row-text'
import { agentStatusGroup } from '../../agents/agent-list-rows'
import { AGENT_LIST_STATUS_RANK } from '../../../../src/shared/agent-status/presentation/agent-list-status'
import {
  agentToolDisplayName,
  agentToolPreviewInput
} from '../../../../src/shared/agent-status/presentation/agent-tool-preview'
import { parseAskFromStatus } from '../../../../src/shared/native-chat/input/native-chat-ask'
import { parseNativeChatApprovalEnvelope } from '../../../../src/shared/native-chat/input/approvals/native-chat-approval-envelope'
import { isAskUserQuestionTool } from '../../../../src/shared/agent-status/lifecycle/agent-question-answered-intent'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../../src/shared/native-chat/input/questions/codex-async-question-input'
import { OMP_ASK_TOOL } from '../../../../src/shared/native-chat/input/questions/omp-ask-form-input'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  getMobileSessionTabTitle,
  resolveMobileTerminalTabAgentId
} from './mobile-terminal-tab-agent'
import {
  agentDotState,
  agentRowTimeAt,
  agentStateLabel,
  type AgentDotState
} from '../../worktree/agent-lineage/agent-row-display'
import type { MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { MobileSessionTab } from './mobile-session-tabs'

export type MobileSessionTabGroup = 'needs-you' | 'working' | 'other'

/** The tab data shared by the header and sidebar. */
export type MobileSessionTabSummary = {
  tab: MobileSessionTab
  title: string
  /** The agent whose icon marks the tab; null draws the tab kind's icon. */
  agentId: string | null
  /** The bot's avatar when this tab is its Home chat, which has no close; replaces `agentId` in the tab mark. */
  botAvatar?: MobileBotAvatarSource
  dotState: AgentDotState | undefined
  group: MobileSessionTabGroup
  /** The desktop Agents list holds this tab's agent unread; hosts with no verdict never set it. */
  unread: boolean
}

/** A row of the all-tabs sheet: the summary plus what only the open sheet shows. */
export type MobileSessionTabRow = MobileSessionTabSummary & {
  /** The agent's state, spoken before the content; empty with no live state. */
  stateWord: string
  /** The parsed ask's lead ("Asks", "Allow Bash?"), drawn before the content; empty for a bare state. */
  askWord: string
  /** What the tab is doing or showing; empty when the title already says it. */
  content: string
  timeAt: number | null
}

/** One desktop tab in the all-tabs sheet: a lone tab, or a split whose panes the phone lists one by one. */
export type MobileSessionTabEntry<T extends MobileSessionTabSummary> =
  | { kind: 'tab'; key: string; tab: T }
  | {
      kind: 'split'
      key: string
      panes: T[]
      /** The most urgent pane's state and section. */
      dotState: AgentDotState | undefined
      group: MobileSessionTabGroup
      unread: boolean
    }

/** A chat tab the host marked as a fork; its title is drawn after the fork mark. */
export function isForkedChatTab(tab: MobileSessionTab): boolean {
  return tab.type === 'agent-session' && tab.forked === true
}

export function mobileSessionTabStatus(tab: MobileSessionTab) {
  // Why: a status restored across a host restart is unconfirmed, so like desktop it shows no live state.
  if (tab.type === 'terminal' && tab.agentStatus && !tab.agentStatus.restoredUnconfirmed) {
    return tab.agentStatus
  }
  if (tab.type === 'agent-session' && tab.chatStatus) {
    return tab.chatStatus
  }
  return undefined
}

function tabGroup(state: AgentDotState | undefined): MobileSessionTabGroup {
  if (!state) {
    return 'other'
  }
  const group = agentStatusGroup(state)
  return group === 'needs-you' || group === 'working' ? group : 'other'
}

function tabContent(
  tab: MobileSessionTab,
  title: string,
  dotState: AgentDotState | undefined
): string {
  switch (tab.type) {
    case 'terminal': {
      const status = tab.agentStatus
      if (!status || !dotState) {
        return ''
      }
      return agentListPreview(status, agentStatusGroup(dotState), title)
    }
    case 'browser':
      return tab.url === title ? '' : tab.url
    case 'markdown':
    case 'file':
      return tab.relativePath === title ? '' : tab.relativePath
    case 'agent-session':
      return ''
  }
}

function tabAgentId(tab: MobileSessionTab, hostAgentIdentity: string | undefined): string | null {
  return tab.type === 'agent-session'
    ? tab.agent
    : tab.type === 'terminal'
      ? resolveMobileTerminalTabAgentId(tab, hostAgentIdentity)
      : null
}

/** One tab as the header and sidebar draw it. */
export function buildMobileSessionTabSummary(
  tab: MobileSessionTab,
  identities: ReadonlyMap<string, string | undefined>,
  now: number,
  t: Translate
): MobileSessionTabSummary {
  const hostAgentIdentity =
    tab.type === 'terminal' && tab.terminal ? identities.get(tab.terminal) : undefined
  const agentId = tabAgentId(tab, hostAgentIdentity)
  const status = mobileSessionTabStatus(tab)
  const dotState = status ? agentDotState(status, now) : undefined
  return {
    tab,
    title: getMobileSessionTabTitle(tab, t, agentId),
    agentId,
    dotState,
    group: tabGroup(dotState),
    unread: (tab.type === 'terminal' || tab.type === 'agent-session') && tab.unread === true
  }
}

// A path keeps its end in view, as the sidebar's rows do.
// A path starts like one or is one unbroken token; a page title such as
// "Pull Request #1 · owner/repo" only contains a slash and must keep its head.
export const isPathTitle = (title: string) =>
  /[\\/]/.test(title) && (/^(~|\.{0,2}[\\/]|[A-Za-z]:\\)/.test(title) || !/\s/.test(title))

// Only individual tab titles can wrap. Keep the clipping rules for joined split headers unchanged.
export const canWrapTabTitle = (title: string) => !isPathTitle(title) && !/^[A-Za-z]:\//.test(title)

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

// Question tools wait for an answer, not a permission; Copilot reports its ask_user as blocked.
export const isQuestionTool = (toolName: string | undefined) =>
  isAskUserQuestionTool(toolName) ||
  toolName === CODEX_ASYNC_QUESTION_TOOL ||
  toolName === OMP_ASK_TOOL ||
  toolName?.replaceAll(/[^a-z]/gi, '').toLowerCase() === 'askuser'

/**
 * What a waiting agent wants, as its ask card puts it: the question, or the tool it needs allowed.
 * Null when the host sent neither (older hosts), so the row keeps its usual preview. A tab's status
 * and a workspace's agent row both carry these fields.
 */
export function mobileAgentAskLine(
  status: { interactivePrompt?: string; toolName?: string | null; toolInput?: string | null },
  dotState: AgentDotState | undefined,
  t: Translate
): { stateWord: string; content: string } | null {
  const { interactivePrompt } = status
  const toolName = status.toolName ?? undefined
  const question = parseAskFromStatus(interactivePrompt, toolName)?.questions[0]?.question
  if (question) {
    return { stateWord: t('session.tabRows.asks', 'Asks'), content: oneLine(question) }
  }
  // Claude reports a permission request as waiting, with the approval in its prompt.
  const approval = parseNativeChatApprovalEnvelope(interactivePrompt)
  if (approval) {
    return {
      stateWord: t('session.tabRows.allowTool', 'Allow {{tool}}?', {
        tool: agentToolDisplayName(approval.tool)
      }),
      content: oneLine(approval.summary ?? agentToolPreviewInput(status, false))
    }
  }
  // Only a permission wait asks to allow its tool; a question tool without its prompt keeps the preview.
  const tool = agentToolDisplayName(toolName)
  if (!tool || isQuestionTool(toolName) || (dotState !== 'blocked' && dotState !== 'permission')) {
    return null
  }
  return {
    stateWord: t('session.tabRows.allowTool', 'Allow {{tool}}?', { tool }),
    content: oneLine(agentToolPreviewInput(status, false))
  }
}

// Why: the preview scans each agent's last message, so only a waiting agent's row (the one line the
// sidebar draws) pays for it, and only while the sidebar shows (STA-15103).
export function buildMobileSessionTabRow(
  summary: MobileSessionTabSummary,
  t: Translate
): MobileSessionTabRow {
  const { tab, title, dotState } = summary
  const ask =
    summary.group === 'needs-you' && tab.type === 'terminal' && tab.agentStatus
      ? mobileAgentAskLine(tab.agentStatus, dotState, t)
      : null
  const stateWord =
    ask?.stateWord ?? (dotState && dotState !== 'idle' ? agentStateLabel(dotState, t) : '')
  const content =
    ask?.content ?? (summary.group === 'needs-you' ? tabContent(tab, title, dotState) : '')
  const timeAt =
    tab.type === 'terminal' && tab.agentStatus && !tab.agentStatus.restoredUnconfirmed
      ? agentRowTimeAt(tab.agentStatus)
      : tab.type === 'agent-session' && tab.chatStatus
        ? tab.chatStatus.updatedAt
        : null
  return { ...summary, stateWord, askWord: ask?.stateWord ?? '', content, timeAt }
}

// The phone gets one tab per split pane; panes of one desktop tab share its id as parentTabId.
export function desktopTabKey(tab: { id: string; type?: string; parentTabId?: string }): string {
  return tab.type === 'terminal' ? (tab.parentTabId ?? tab.id) : tab.id
}

/** How many tabs the desktop shows: a split counts once, however many panes it has. */
export function countMobileSessionDesktopTabs(tabs: readonly { tab: MobileSessionTab }[]): number {
  return new Set(tabs.map((row) => desktopTabKey(row.tab))).size
}

function mostUrgent(states: readonly (AgentDotState | undefined)[]): AgentDotState | undefined {
  return states.reduce<AgentDotState | undefined>(
    (best, state) =>
      state && (!best || AGENT_LIST_STATUS_RANK[state] < AGENT_LIST_STATUS_RANK[best])
        ? state
        : best,
    undefined
  )
}

/** Each desktop tab's panes, in tab order: a split's panes share its key, a lone tab has one. */
function panesByDesktopTab<T extends MobileSessionTabSummary>(
  tabs: readonly T[]
): Map<string, T[]> {
  const panesByKey = new Map<string, T[]>()
  for (const row of tabs) {
    const key = desktopTabKey(row.tab)
    const panes = panesByKey.get(key)
    if (panes) {
      panes.push(row)
    } else {
      panesByKey.set(key, [row])
    }
  }
  return panesByKey
}

/** Folds each split's panes into one entry at its first pane's place, in tab order. */
export function groupMobileSessionSplitTabs<T extends MobileSessionTabSummary>(
  tabs: readonly T[]
): MobileSessionTabEntry<T>[] {
  const entries: MobileSessionTabEntry<T>[] = []
  for (const [key, panes] of panesByDesktopTab(tabs)) {
    if (panes.length === 1) {
      entries.push({ kind: 'tab', key: panes[0].tab.id, tab: panes[0] })
      continue
    }
    const dotState = mostUrgent(panes.map((pane) => pane.dotState))
    entries.push({
      kind: 'split',
      key,
      panes,
      dotState,
      group: tabGroup(dotState),
      unread: panes.some((pane) => pane.unread)
    })
  }
  return entries
}

/** The pane a split opens on from outside: the desktop's active pane, else the split's focused leaf, else its first. */
export function mobileSessionSplitDefaultPane<T extends MobileSessionTabSummary>(
  panes: readonly T[]
): T {
  return (
    panes.find((pane) => pane.tab.isActive) ??
    panes.find(
      ({ tab }) =>
        tab.type === 'terminal' && !!tab.leafId && tab.leafId === tab.parentLayout?.activeLeafId
    ) ??
    panes[0]
  )
}

/**
 * The tabs a swipe steps to, in the desktop's tab order and wrapping at both ends. A split is one
 * stop that lands on the pane last open in it, else the desktop's active or focused pane, else its first; a
 * lone desktop tab has no stops. `lastPane` (by split key) is updated here and keeps only live splits.
 */
export function mobileSessionSwipeStops<T extends MobileSessionTabSummary>(
  rows: readonly T[],
  activeTabId: string | null,
  lastPane: Map<string, string>
): { previous: T | undefined; next: T | undefined } {
  const groups = [...panesByDesktopTab(rows)]
  const liveSplits = new Set(groups.flatMap(([key, panes]) => (panes.length > 1 ? [key] : [])))
  for (const key of lastPane.keys()) {
    if (!liveSplits.has(key)) {
      lastPane.delete(key)
    }
  }
  const index = groups.findIndex(([, panes]) => panes.some((pane) => pane.tab.id === activeTabId))
  if (index === -1) {
    return { previous: undefined, next: undefined }
  }
  const [activeKey, activePanes] = groups[index]
  if (activeTabId !== null && activePanes.length > 1) {
    lastPane.set(activeKey, activeTabId)
  }
  if (groups.length < 2) {
    return { previous: undefined, next: undefined }
  }
  const stop = ([key, panes]: [string, T[]]): T =>
    panes.find((pane) => pane.tab.id === lastPane.get(key)) ?? mobileSessionSplitDefaultPane(panes)
  return {
    previous: stop(groups[(index - 1 + groups.length) % groups.length]),
    next: stop(groups[(index + 1) % groups.length])
  }
}
