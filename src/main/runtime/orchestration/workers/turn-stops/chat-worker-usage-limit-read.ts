import { usageLimitSwitchReasonSentence } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-switch-reason'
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
  mayContinue?: true
  stalledSince?: number
  /** When the first escalation said Orca would continue it. */
  promisedAt?: number
  /** When the next reminder is due if Orca's planned continue never comes. */
  remindAt?: number
  /** Orca may still continue it but could not say when. */
  unconfirmed?: true
}

/** Wait for an automatic account switch that may take over this usage-limit turn; null when none runs. */
export async function awaitChatWorkerLimitSwitch(
  sessionId: string,
  turnItemId: string
): Promise<'moved' | 'stays' | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  try {
    return (await host.usageLimitContinue?.awaitLimitSwitch?.(sessionId, turnItemId)) ?? null
  } catch {
    return null
  }
}

/** Why Orca left the chat on its account, as the one sentence its row gives. */
export function readChatWorkerSwitchReason(sessionId: string, turnItemId: string): string {
  const reason = getStructuredAgentSessionHost()?.usageLimitContinue?.switchReason(sessionId, {
    turnItemId
  })
  return reason ? ` ${usageLimitSwitchReasonSentence(reason)}` : ''
}

/** Awaits any automatic account switch first; returns 'moved' when another account took over. */
export async function readChatWorkerUsageLimitAfterSwitch(
  sessionId: string,
  turnItemId: string
): Promise<ChatWorkerUsageLimit | 'moved' | null> {
  if ((await awaitChatWorkerLimitSwitch(sessionId, turnItemId)) === 'moved') {
    return 'moved'
  }
  return readChatWorkerUsageLimit(sessionId, turnItemId)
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
