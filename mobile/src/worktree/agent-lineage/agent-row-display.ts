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

export function agentDotState(
  row: AgentRowVerdictSource &
    Pick<RuntimeWorktreeAgentRow, 'workingMode' | 'hasLivePty'> &
    Parameters<typeof isAgentStatusFresh>[0],
  now: number
): AgentDotState {
  const mark = agentVerdictDisplayMark(row)
  if (mark) {
    return mark
  }
  if (row.state === 'done') {
    return 'done'
  }
  // Decay stale active states like desktop: a live terminal can't prove the agent ended, so it reads unverifiable.
  // A cached row can outlive its host, so the host's shell watch does not count here.
  if (!isAgentStatusFresh({ ...row, mainAgent: undefined }, now)) {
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

/** "5m", "2h", "3d" in the UI language; the usage widget builds its reset countdown from these too. */
export function formatCompactUnit(
  count: number,
  unit: 'minute' | 'hour' | 'day',
  t: Translate
): string {
  if (unit === 'minute') {
    return count === 1
      ? t('worktree.agentRowDisplay.minutes_one', '{{count}}m', { count })
      : t('worktree.agentRowDisplay.minutes_other', '{{count}}m', { count })
  }
  if (unit === 'hour') {
    return count === 1
      ? t('worktree.agentRowDisplay.hours_one', '{{count}}h', { count })
      : t('worktree.agentRowDisplay.hours_other', '{{count}}h', { count })
  }
  return count === 1
    ? t('worktree.agentRowDisplay.days_one', '{{count}}d', { count })
    : t('worktree.agentRowDisplay.days_other', '{{count}}d', { count })
}

function elapsedMinutes(ts: number, now: number): number {
  return Math.max(0, Math.floor((now - ts) / 60_000))
}

// Round to the displayed unit so a clock tick can skip both translation and rendering.
export function displayedAgeMinutes(ts: number, now: number): number {
  const minutes = elapsedMinutes(ts, now)
  const unit = minutes < 60 ? 1 : minutes < 1440 ? 60 : 1440
  return Math.floor(minutes / unit) * unit
}

export function formatTimeAgo(ts: number, now: number, t: Translate): string {
  return formatElapsedMinutes(elapsedMinutes(ts, now), t)
}

export function formatElapsedMinutes(minutes: number, t: Translate): string {
  if (minutes === 0) {
    return t('worktree.agentRowDisplay.justNow', 'just now')
  }
  if (minutes < 60) {
    return formatCompactUnit(minutes, 'minute', t)
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return formatCompactUnit(hours, 'hour', t)
  }
  return formatCompactUnit(Math.floor(hours / 24), 'day', t)
}
