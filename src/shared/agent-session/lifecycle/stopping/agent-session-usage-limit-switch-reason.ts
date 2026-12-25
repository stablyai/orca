const SENTENCES = {
  'external-login': "This login can't switch accounts.",
  'no-other-account': 'No other account is available to switch to.',
  'all-cooling-down': 'Another account is out of usage.',
  'all-paused': 'Another account is paused.',
  'not-signed-in': 'Another account needs signing in again.',
  'history-cannot-move': "This chat can't continue on another account.",
  failed: "Couldn't switch accounts."
}

export type AgentSessionUsageLimitSwitchReason = keyof typeof SENTENCES

/** The reason to show for a recorded switch decision, if it names one. */
export function shownUsageLimitSwitchReason(
  decision: string | undefined,
  account?: string | null
): AgentSessionUsageLimitSwitchReason | undefined {
  if (
    account?.startsWith('auth:') &&
    (decision === 'source_unknown' || decision === 'unnamed' || decision === 'not_eligible')
  ) {
    return 'external-login'
  }
  if (decision === 'external_login') {
    return 'external-login'
  }
  if (
    decision === 'timeout' ||
    decision === 'switch_failed' ||
    decision === 'could-not-check' ||
    decision === 'continue_failed'
  ) {
    return 'failed'
  }
  return isShownReason(decision) ? decision : undefined
}

function isShownReason(value: unknown): value is AgentSessionUsageLimitSwitchReason {
  return typeof value === 'string' && Object.hasOwn(SENTENCES, value)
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

/** The reason as one plain sentence for an agent's report; people read it translated in the row. */
export function usageLimitSwitchReasonSentence(reason: AgentSessionUsageLimitSwitchReason): string {
  return SENTENCES[reason]
}
