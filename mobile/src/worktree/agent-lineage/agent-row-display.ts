import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { Worktree } from '../workspace-list/workspace-list-types'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { isAgentStatusFresh } from '../../../../src/shared/agent-status/contracts/agent-status-freshness'
import { agentVerdictDisplayMark } from '../../../../src/shared/agent-status/lifecycle/agent-main-agent-verdict'
import { resolveDecayedAgentRowState } from '../../../../src/shared/agent-status/presentation/agent-row-decay-state'
import { getAgentRowPrimaryText } from '../../../../src/shared/agent-status/presentation/agent-row-primary-text'
import type { AgentListStatus } from '../../../../src/shared/agent-status/presentation/agent-list-status'
import type { Translate } from '../../i18n/mobile-i18n'

// Desktop AgentStateDot's vocabulary.
export type AgentDotState = AgentListStatus

// A session tab's AgentStatusEntry leaves `interrupted` optional; worktree rows always send it.
type AgentRowVerdictSource = Pick<RuntimeWorktreeAgentRow, 'state' | 'mainAgent'> & {
  interrupted?: boolean
}

type WorkspaceAgentRow = RuntimeWorktreeAgentRow & { emptyChat?: true }

export function workspaceAgentRows({
  agents,
  emptyChats
}: Worktree): WorkspaceAgentRow[] | undefined {
  if (!emptyChats?.length) {
    return agents
  }
  const rows: WorkspaceAgentRow[] = [...(agents ?? [])]
  for (const chat of emptyChats) {
    rows.push({
      paneKey: chatPaneKey(chat.sessionId),
      agentType: chat.agentType,
      conversationName: chat.conversationName,
      emptyChat: true,
      state: 'done',
      stateStartedAt: chat.updatedAt,
      updatedAt: chat.updatedAt,
      parentPaneKey: null,
      prompt: '',
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false
    })
  }
  return rows
}

export function agentDotState(
  row: AgentRowVerdictSource &
    Pick<WorkspaceAgentRow, 'workingMode' | 'hasLivePty' | 'emptyChat'> &
    Parameters<typeof isAgentStatusFresh>[0],
  now: number
): AgentDotState {
  if (row.emptyChat) {
    return 'idle'
  }
  const mark = agentVerdictDisplayMark(row)
  if (mark) {
    return mark
  }
  if (row.state === 'done') {
    return 'done'
  }
  // Decay stale active states like desktop: a live terminal can't prove the agent ended, so it reads unverifiable.
  if (!isAgentStatusFresh(row, now)) {
    return resolveDecayedAgentRowState(row, row.hasLivePty === true)
  }
  if (row.state === 'working') {
    return row.workingMode === 'monitoring' ? 'monitoring' : 'working'
  }
  return row.state === 'blocked' || row.state === 'waiting' ? row.state : 'idle'
}

// Mirrors desktop agentStateLabel.
export function agentStateLabel(state: AgentDotState, t: Translate): string {
  switch (state) {
    case 'working':
      return t('worktree.agentRowDisplay.working', 'Working')
    case 'monitoring':
      return t('worktree.agentRowDisplay.monitoring', 'Monitoring background tasks')
    case 'blocked':
      return t('worktree.agentRowDisplay.blocked', 'Blocked')
    case 'waiting':
      return t('worktree.agentRowDisplay.waiting', 'Waiting for input')
    case 'interrupted':
      return t('worktree.agentRowDisplay.interrupted', 'Interrupted')
    case 'failed':
      return t('worktree.agentRowDisplay.failed', 'Failed')
    case 'unconfirmed':
      return t('worktree.agentRowDisplay.unconfirmed', 'Couldn’t confirm')
    case 'done':
      return t('worktree.agentRowDisplay.done', 'Done')
    case 'idle':
      return t('worktree.agentRowDisplay.idle', 'Idle')
    case 'unverifiable':
      return t('worktree.agentRowDisplay.unverifiable', 'No recent update')
    case 'permission':
      return t('worktree.agentRowDisplay.permission', 'Needs attention')
  }
}

/** The row's label when it leads with a forked chat's name: that name and what follows it. */
export function agentDisplayForkedLead(
  row: RuntimeWorktreeAgentRow,
  label: string
): { name: string; rest: string } | null {
  const name = row.conversationName?.trim()
  return row.conversationForked && name && label.startsWith(name)
    ? { name, rest: label.slice(name.length) }
    : null
}

// Match desktop's compact row: name then message, else message → prompt → state; Stop leads while ending the turn.
export function agentDisplayLabel(row: RuntimeWorktreeAgentRow, now: number, t: Translate): string {
  const name = row.conversationName?.trim()
  const message = row.lastAssistantMessage?.trim()
  if (row.state === 'working' && row.mainAgent?.stopping === true) {
    const stopping = t('worktree.agentRowDisplay.stopping', 'Stopping…')
    return name ? `${stopping} · ${name}` : stopping
  }
  if (name) {
    return message ? `${name} · ${message}` : name
  }
  if (message) {
    return message
  }
  const prompt = getAgentRowPrimaryText({ prompt: row.prompt })
  if (prompt) {
    return prompt
  }
  return agentStateLabel(agentDotState(row, now), t)
}

// Mirror desktop lastEnteredDoneAt: date main-agent failures independently while subagents remain active.
export function agentRowTimeAt(
  row: AgentRowVerdictSource & Pick<RuntimeWorktreeAgentRow, 'stateStartedAt'>
): number {
  if (row.state !== 'done' && row.mainAgent && agentVerdictDisplayMark(row) === 'failed') {
    return row.mainAgent.stateStartedAt
  }
  return row.stateStartedAt
}

export function formatTimeAgo(ts: number, now: number, t: Translate): string {
  const delta = now - ts
  if (delta < 60_000) {
    return t('worktree.agentRowDisplay.justNow', 'just now')
  }
  const minutes = Math.max(0, Math.floor(delta / 60_000))
  if (minutes < 60) {
    const count = minutes
    return count === 1
      ? t('worktree.agentRowDisplay.minutes_one', '{{count}}m', { count })
      : t('worktree.agentRowDisplay.minutes_other', '{{count}}m', { count })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    const count = hours
    return count === 1
      ? t('worktree.agentRowDisplay.hours_one', '{{count}}h', { count })
      : t('worktree.agentRowDisplay.hours_other', '{{count}}h', { count })
  }
  const count = Math.floor(hours / 24)
  return count === 1
    ? t('worktree.agentRowDisplay.days_one', '{{count}}d', { count })
    : t('worktree.agentRowDisplay.days_other', '{{count}}d', { count })
}
