/** Why Orca left a usage-limited chat on its account, for display. A wait, a person's own action,
 *  newer work and an unproven cause name nothing. */
export const AGENT_SESSION_USAGE_LIMIT_SWITCH_REASONS = [
  'external-login',
  'no-other-account',
  'all-cooling-down',
  'all-paused',
  'not-signed-in',
  'history-cannot-move',
  'failed'
] as const

export type AgentSessionUsageLimitSwitchReason =
  (typeof AGENT_SESSION_USAGE_LIMIT_SWITCH_REASONS)[number]

const SHOWN: Readonly<Record<string, AgentSessionUsageLimitSwitchReason>> = {
  external_login: 'external-login',
  'no-other-account': 'no-other-account',
  'all-cooling-down': 'all-cooling-down',
  'all-paused': 'all-paused',
  'not-signed-in': 'not-signed-in',
  'history-cannot-move': 'history-cannot-move',
  'could-not-check': 'failed',
  timeout: 'failed',
  switch_failed: 'failed',
  continue_failed: 'failed'
}

/** The reason to show for a recorded switch decision, if it names one. */
export function shownUsageLimitSwitchReason(
  decision: string | undefined
): AgentSessionUsageLimitSwitchReason | undefined {
  return decision === undefined || !Object.hasOwn(SHOWN, decision) ? undefined : SHOWN[decision]
}

function isShownReason(value: unknown): value is AgentSessionUsageLimitSwitchReason {
  return AGENT_SESSION_USAGE_LIMIT_SWITCH_REASONS.some((reason) => reason === value)
}

/** A published reason for this cut; a newer host's unknown reason reads as none. */
export function usageLimitSwitchReasonForCut(
  published: { turnItemId?: unknown; reason?: unknown } | undefined,
  turnItemId: string | undefined
): AgentSessionUsageLimitSwitchReason | undefined {
  const reason = published?.reason
  return turnItemId !== undefined && published?.turnItemId === turnItemId && isShownReason(reason)
    ? reason
    : undefined
}

const SENTENCES: Readonly<Record<AgentSessionUsageLimitSwitchReason, string>> = {
  'external-login': "This login can't switch accounts.",
  'no-other-account': 'No other account is saved.',
  'all-cooling-down': 'All saved accounts are used up.',
  'all-paused': 'The other accounts are paused.',
  'not-signed-in': 'The other accounts need signing in again.',
  'history-cannot-move': "This chat can't continue on another account.",
  failed: "Couldn't switch accounts."
}

/** The reason as one plain sentence for an agent's report; people read it translated in the row. */
export function usageLimitSwitchReasonSentence(reason: AgentSessionUsageLimitSwitchReason): string {
  return SENTENCES[reason]
}

export type UsageLimitUnswitchedSession = {
  sessionId: string
  turnItemId: string
  reason: AgentSessionUsageLimitSwitchReason
}

/** Every chat in a window's status snapshot that Orca left on its account, with why: derived from
 *  the statuses already there, so it is empty again as soon as they say nothing. */
export function usageLimitUnswitchedSessions(
  statuses: Iterable<{
    sessionId: string
    usageLimitSwitchReason?: { turnItemId?: unknown; reason?: unknown }
  }>
): UsageLimitUnswitchedSession[] {
  const sessions: UsageLimitUnswitchedSession[] = []
  for (const { sessionId, usageLimitSwitchReason: published } of statuses) {
    const turnItemId = published?.turnItemId
    const reason =
      typeof turnItemId === 'string'
        ? usageLimitSwitchReasonForCut(published, turnItemId)
        : undefined
    if (reason && typeof turnItemId === 'string') {
      sessions.push({ sessionId, turnItemId, reason })
    }
  }
  return sessions
}
