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

/** Original passive hold promise carried across repeat limits when no new coordinator work arrived. */
export type PassiveUsageLimitOrigin = {
  promise: string
  since: number
  promised: number
  afterSeq: number
}

/** A usage-limit hold stays passive only while Orca has an automatic continue scheduled at a known time. */
export function isPassiveUsageLimit<T extends { continues?: unknown; continuesAt?: unknown }>(
  usageLimit: T | null | undefined
): usageLimit is T & { continues: true; continuesAt: number } {
  return (
    usageLimit?.continues === true &&
    typeof usageLimit.continuesAt === 'number' &&
    Number.isFinite(usageLimit.continuesAt)
  )
}

/** What a report carries of a limit. `stalledSince`: Orca's promised continue never came; when it stopped. */
export type UsageLimitFacts = Partial<ChatWorkerUsageLimit> & {
  /** When the passive usage-limit hold was first recorded (epoch ms). */
  heldSince?: number
  /** Original promise preserved across repeat auto-continued limits with no new coordinator mail. */
  origin?: PassiveUsageLimitOrigin
  stalledSince?: number
  /** When the first escalation said Orca would continue it. */
  promisedAt?: number
  /** When the next reminder is due if Orca's planned continue never comes. */
  remindAt?: number
  /** Orca may still continue it but could not say when. */
  unconfirmed?: true
}

/** Read for the failed turn: a later or other cut never continues it. Null when unreadable. */
export async function readChatWorkerUsageLimit(
  sessionId: string,
  turnItemId: string
): Promise<ChatWorkerUsageLimit | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  try {
    const [state, disposition] = await Promise.all([
      host.readUsageLimitContinue(sessionId),
      host.usageLimitContinue.disposition(sessionId, turnItemId)
    ])
    const known = state?.turnItemId === turnItemId ? state : undefined
    const continues = disposition === 'pending'
    return {
      continues,
      ...(known ? { resetsAt: known.resetsAt } : {}),
      ...(continues && known?.state === 'scheduled'
        ? { continuesAt: known.continueAt ?? known.resetsAt }
        : {}),
      ...(known?.state === 'cancelled' ? { cancelled: true as const } : {})
    }
  } catch {
    return null
  }
}
