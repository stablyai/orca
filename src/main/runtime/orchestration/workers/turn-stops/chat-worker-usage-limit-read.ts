import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** A chat worker's usage-limit stop as Orca's automatic continue sees it. */
export type ChatWorkerUsageLimit = {
  /** Orca still continues the chat by itself. */
  continues: boolean
  resetsAt?: number
  /** When it continues; absent while it waits for its account to show room. */
  continuesAt?: number
  /** A person cancelled the automatic continue for this limit. */
  cancelled?: true
}

/** What a report carries of a limit. `stalledSince`: Orca's promised continue never came; when it stopped. */
export type UsageLimitFacts = Partial<ChatWorkerUsageLimit> & {
  stalledSince?: number
  /** When the first escalation said Orca would continue it. */
  promisedAt?: number
  /** When the next reminder is due if Orca's planned continue never comes. */
  remindAt?: number
  /** Orca may still continue it but could not say when. */
  unconfirmed?: true
  ended?: 'disabled' | 'failed'
}

/** Read the failed turn, then decide while recording its report, without yielding to an outcome. */
export async function prepareChatWorkerUsageLimit(
  sessionId: string,
  turnItemId: string
): Promise<(() => ChatWorkerUsageLimit) | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  try {
    const read = await host.usageLimitContinue.readTurn(sessionId, turnItemId)
    return () => {
      const { state, disposition } = read()
      const continues = disposition === 'pending'
      return {
        continues,
        ...(state ? { resetsAt: state.resetsAt } : {}),
        ...(continues && state?.state === 'scheduled'
          ? { continuesAt: state.continueAt ?? state.resetsAt }
          : {}),
        ...(state?.state === 'cancelled' ? { cancelled: true as const } : {})
      }
    }
  } catch {
    return null
  }
}
