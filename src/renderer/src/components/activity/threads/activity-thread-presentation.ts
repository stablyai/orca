import { agentShownMessage } from '#shared/agent-status/presentation/agent-shown-message'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import {
  agentListStatusNeedsYou,
  type AgentListStatus as ActivityThreadStatusId
} from '../../../../../shared/agent-status/presentation/agent-list-status'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { getAgentRowPrimaryText } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import { showsAgentToolPreview } from '../../../../../shared/agent-status/presentation/agent-row-tool-preview'
import {
  agentMainAgentVerdict,
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import {
  getActivityThreadTaskTitle,
  getActivityThreadWorkspaceTitle,
  resolveActivityThreadStatusPreview
} from '@/lib/workspace/activity/activity-thread-display'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityGroupBy } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isHistoricalActivityState } from '../events/activity-event-state'
import type {
  ActivityEvent,
  ActivityLiveAgentState,
  AgentPaneThread
} from './activity-thread-types'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const ACTIVITY_THREAD_RESPONSE_RENDER_PREVIEW_MAX_LENGTH = 320

const ABSOLUTE_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

export function formatAbsoluteDate(timestamp: number, intlLocale?: string): string {
  return uiDateTimeFormat(ABSOLUTE_DATE_OPTIONS, intlLocale).format(new Date(timestamp))
}

export function formatRelativeTime(
  timestamp: number,
  now = Date.now(),
  intlLocale?: string
): string {
  return formatUiRelativeTime(timestamp - now, intlLocale, now)
}

function truncatePreservingSurrogates(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value
  }
  const truncated = value.slice(0, maxLength)
  const lastCode = truncated.charCodeAt(truncated.length - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return truncated.slice(0, -1)
  }
  return truncated
}

export function activityThreadResponseRenderPreview({
  responsePreview
}: {
  responsePreview: string
}): string {
  const trimmed = responsePreview.trim()
  if (trimmed.length <= ACTIVITY_THREAD_RESPONSE_RENDER_PREVIEW_MAX_LENGTH) {
    return trimmed
  }
  return `${truncatePreservingSurrogates(
    trimmed,
    ACTIVITY_THREAD_RESPONSE_RENDER_PREVIEW_MAX_LENGTH
  ).trimEnd()}...`
}

export function agentTitle(event: ActivityEvent): string {
  if (event.state === 'working') {
    return 'Agent working'
  }
  if (event.state === 'done') {
    switch (agentMainAgentVerdict(event.entry)) {
      // A turn cut short by anything but the user is a fault, as a failure is.
      case 'failure':
      case 'interruption':
        return 'Agent failed'
      case 'cancellation':
      case 'superseded':
        return 'Agent interrupted'
      case 'unconfirmed':
        return 'Couldn’t confirm agent finished'
      case 'success':
      case null:
        return 'Agent finished'
    }
  }
  return event.state === 'waiting' ? 'Agent waiting for input' : 'Agent needs input'
}

export function agentSummary(event: ActivityEvent): string {
  const prompt = getAgentRowPrimaryText(event.entry)
  if (event.state === 'working') {
    return prompt || 'The agent is working on the current turn.'
  }
  if (event.state === 'done') {
    const message = agentShownMessage(event.entry.lastAssistantMessage).trim()
    return message || prompt || 'Completed the current turn.'
  }
  return (
    prompt ||
    agentShownMessage(event.entry.lastAssistantMessage).trim() ||
    'The agent paused for user input.'
  )
}

export function agentMeta(event: ActivityEvent): string {
  const agent = formatAgentTypeLabel(event.agentType)
  if (event.state === 'working') {
    return `${agent} ${event.state}`
  }
  if (event.state === 'done') {
    switch (agentMainAgentVerdict(event.entry)) {
      case 'failure':
      case 'interruption':
        return `${agent} failed`
      case 'cancellation':
      case 'superseded':
        return `${agent} interrupted`
      case 'unconfirmed':
        return `${agent} unconfirmed`
      case 'success':
      case null:
        return `${agent} completed`
    }
  }
  return event.state === 'waiting' ? `${agent} waiting` : `${agent} blocked`
}

// Why: rows need a stable task identity across follow-up turns; the live turn prompt ("yes", "ok proceed") must not replace the task title.
export function paneTitleForEntry(
  entry: AgentStatusEntry,
  tab: TerminalTab,
  generatedTitlesEnabled: boolean
): string {
  return getActivityThreadTaskTitle({ entry, tab, generatedTitlesEnabled })
}

export function paneTitleForEvent(event: ActivityEvent, generatedTitlesEnabled: boolean): string {
  return paneTitleForEntry(event.entry, event.tab, generatedTitlesEnabled)
}

export function statusPreviewForEntry(
  entry: AgentStatusEntry,
  agentState?: AgentStatusState | null,
  previousPreview?: string
): string {
  return resolveActivityThreadStatusPreview(entry, agentState, previousPreview)
}

/** Keep grouping, labels and clear-completed on one verdict classifier. */
export function activityThreadStatusId(thread: AgentPaneThread): ActivityThreadStatusId {
  // Why: a failed main agent outranks the subagent work still holding its row live.
  if (thread.currentAgentEntry && agentVerdictDisplayMark(thread.currentAgentEntry) === 'failed') {
    return 'failed'
  }
  if (thread.currentAgentState) {
    return thread.currentAgentState
  }
  const row = settledThreadRow(thread)
  if (!row) {
    return 'done'
  }
  return row.state === 'done' ? (agentVerdictDisplayMark(row) ?? 'done') : row.state
}

/** What a thread without a live turn shows: its pane's row, else its newest event. */
function settledThreadRow({
  paneEntry,
  latestEvent
}: AgentPaneThread): AgentMainAgentVerdictSource | { state: 'idle' } | undefined {
  // Why the pane's row: an answered ask's done predates the blocked event, and a clear can hide it.
  if (paneEntry && isHistoricalActivityState(paneEntry.state)) {
    return paneEntry
  }
  // An ask in history is over once its pane works again; the main agent's own state then speaks.
  if (paneEntry && latestEvent && agentListStatusNeedsYou(latestEvent.state)) {
    const { mainAgent } = paneEntry
    return mainAgent && isHistoricalActivityState(mainAgent.state)
      ? { state: mainAgent.state, mainAgent }
      : { state: 'idle' }
  }
  return latestEvent?.entry
}

function threadCurrentState(
  thread: AgentPaneThread
): ActivityLiveAgentState | AgentStatusState | 'idle' | null {
  return thread.currentAgentState ?? settledThreadRow(thread)?.state ?? null
}

export function threadAgentStateLabel(thread: AgentPaneThread, t: Translate = translate): string {
  return activityStatusLabel(activityThreadStatusId(thread), t)
}

export function activityStatusLabel(status: ActivityThreadStatusId, t: Translate): string {
  // Literal translation keys/fallbacks register catalog references and avoid bundling every state string at boot.
  switch (status) {
    case 'working':
      return t('auto.components.activity.ActivityPrototypePage.state.working', 'Working')
    case 'monitoring':
      return t(
        'auto.components.activity.ActivityPrototypePage.state.monitoring',
        'Monitoring background tasks'
      )
    case 'blocked':
      return t('auto.components.activity.ActivityPrototypePage.state.blocked', 'Blocked')
    case 'waiting':
      return t('auto.components.activity.ActivityPrototypePage.state.waiting', 'Waiting for input')
    case 'interrupted':
      return t('auto.components.activity.ActivityPrototypePage.interrupted', 'Interrupted')
    case 'failed':
      return t('auto.components.activity.ActivityPrototypePage.state.failed', 'Failed')
    case 'done':
      return t('auto.components.activity.ActivityPrototypePage.state.done', 'Done')
    case 'idle':
      return t('auto.components.activity.ActivityPrototypePage.state.idle', 'Idle')
    case 'unverifiable':
      return t(
        'auto.components.activity.ActivityPrototypePage.state.unverifiable',
        'No recent update'
      )
    case 'unconfirmed':
      return t(
        'auto.components.activity.ActivityPrototypePage.state.unconfirmed',
        'Couldn’t confirm'
      )
    case 'permission':
      return t('auto.components.activity.ActivityPrototypePage.state.permission', 'Needs attention')
  }
}

export type ActivityThreadStatusKind = 'tool' | 'message' | 'state' | 'none'

export type ActivityThreadRowCopy = {
  taskTitle: string
  statusLine: string
  statusKind: ActivityThreadStatusKind
  needsAttention: boolean
  workspaceLabel: string
}

function normalizeScanLabel(value: string): string {
  return value.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ')
}

function previewDuplicatesIdentity(preview: string, labels: readonly string[]): boolean {
  const normalized = normalizeScanLabel(preview)
  if (!normalized) {
    return true
  }
  return labels.some((label) => normalized === normalizeScanLabel(label))
}

export function activityThreadRowCopy(
  thread: AgentPaneThread,
  t?: Translate
): ActivityThreadRowCopy {
  const workspaceLabel = getActivityThreadWorkspaceTitle(thread.worktree)
  const taskTitle = thread.paneTitle.trim() || workspaceLabel
  const renderedPreview = activityThreadResponseRenderPreview({
    responsePreview: thread.responsePreview
  })
  const liveState = threadCurrentState(thread)
  const toolPreviewState = liveState === 'monitoring' ? null : liveState
  const state = activityThreadStatusId(thread)
  const needsAttention = agentListStatusNeedsYou(state)
  if (
    state !== 'unverifiable' &&
    renderedPreview &&
    !previewDuplicatesIdentity(renderedPreview, [
      taskTitle,
      workspaceLabel,
      thread.repo?.displayName ?? ''
    ])
  ) {
    return {
      taskTitle,
      statusLine: renderedPreview,
      // Monitoring is a distinct live state, not a tool-running row state.
      statusKind: showsAgentToolPreview(toolPreviewState) ? 'tool' : 'message',
      needsAttention,
      workspaceLabel
    }
  }
  if (state !== 'done' && state !== 'idle') {
    return {
      taskTitle,
      statusLine: threadAgentStateLabel(thread, t),
      statusKind: 'state',
      needsAttention,
      workspaceLabel
    }
  }
  return { taskTitle, statusLine: '', statusKind: 'none', needsAttention, workspaceLabel }
}

const plainMessagePreviewCache = new WeakMap<AgentPaneThread, string>()

export function activityThreadPlainMessagePreview(thread: AgentPaneThread): string {
  const cached = plainMessagePreviewCache.get(thread)
  if (cached !== undefined) {
    return cached
  }
  const { statusKind, statusLine } = activityThreadRowCopy(thread)
  const preview = statusKind === 'message' ? markdownPlainText(statusLine) : ''
  plainMessagePreviewCache.set(thread, preview)
  return preview
}

/** The row names what its group header doesn't: the project chip, the workspace, or both. */
export function activityThreadRowIdentity(
  thread: {
    repo: Pick<Repo, 'displayName'> | null
    worktree: Pick<Worktree, 'displayName' | 'branch'>
  },
  groupBy: ActivityGroupBy
): { showProject: boolean; showWorkspace: boolean } {
  const showProject = thread.repo !== null && groupBy !== 'project'
  // Why: the worktree group header shows the raw display name, which can be empty.
  const headerNamesWorkspace =
    groupBy === 'worktree' && Boolean(thread.worktree.displayName?.trim())
  // Why: a folder workspace without a custom name falls back to the project name; the chip lowercases it.
  const repeatsProject =
    showProject &&
    getActivityThreadWorkspaceTitle(thread.worktree).toLowerCase() ===
      thread.repo?.displayName.trim().toLowerCase()
  return {
    showProject,
    showWorkspace: !showProject || !(headerNamesWorkspace || repeatsProject)
  }
}
