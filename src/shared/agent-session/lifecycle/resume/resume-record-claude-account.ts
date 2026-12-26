import type { AgentStatusEntry } from '../../../agent-status/contracts/agent-status-types'
import type { SleepingAgentLaunchConfig, SleepingAgentSessionRecord } from '../agent-session-resume'
import { recoveryRecordTargetsSameSession } from './agent-resume-record-equivalence'

/**
 * Main's pinned account for a Claude record whose launch config lacks one: after a restart the
 * window's launch record is gone while main's pinned registry survives, so a later resume must not
 * fall back to the project's current default. Kept apart from the launch config so current
 * settings are never recorded as the session's original launch options.
 */
export function mainPinnedClaudeAccountFallback(
  entry: Pick<AgentStatusEntry, 'agentType' | 'claudeAccountId'>,
  launchConfig: SleepingAgentLaunchConfig | undefined
): string | undefined {
  return entry.agentType === 'claude' && !launchConfig?.claudeAccountId
    ? (entry.claudeAccountId ?? undefined)
    : undefined
}

export function withFinishedTurnSettings(
  slept: SleepingAgentSessionRecord,
  live: SleepingAgentSessionRecord
): SleepingAgentSessionRecord {
  const launchConfig = live.launchConfig ?? slept.launchConfig
  const claudeAccountId = live.launchConfig?.claudeAccountId ?? live.claudeAccountId
  return {
    ...slept,
    providerSession: {
      ...slept.providerSession,
      ...(live.providerSession.model ? { model: live.providerSession.model } : {}),
      effort: live.providerSession.effort,
      permissionMode: live.providerSession.permissionMode
    },
    launchConfig:
      launchConfig && claudeAccountId ? { ...launchConfig, claudeAccountId } : launchConfig,
    claudeAccountId: launchConfig ? undefined : claudeAccountId
  }
}

/**
 * A status row loses its pinned account once the pane's process is gone (a sleeping row's later
 * publishes), so its absence is no evidence: a conversation keeps the account it ran on.
 */
export function withSameSessionClaudeAccount(
  existing: SleepingAgentSessionRecord | undefined,
  live: SleepingAgentSessionRecord
): SleepingAgentSessionRecord {
  const saved = existing?.launchConfig?.claudeAccountId ?? existing?.claudeAccountId
  if (
    !saved ||
    live.claudeAccountId ||
    live.launchConfig?.claudeAccountId ||
    !recoveryRecordTargetsSameSession(existing, live)
  ) {
    return live
  }
  return live.launchConfig
    ? { ...live, launchConfig: { ...live.launchConfig, claudeAccountId: saved } }
    : { ...live, claudeAccountId: saved }
}
