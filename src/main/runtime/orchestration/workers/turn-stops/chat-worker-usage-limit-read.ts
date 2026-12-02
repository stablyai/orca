import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { heldTurn } from './chat-worker-usage-limit-stall-report'
import type { WorkerRequestError } from './worker-turn-stop-report'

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

function isWorkerRequestError(value: unknown): value is WorkerRequestError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'facts' in value &&
    typeof value.facts === 'object' &&
    value.facts !== null
  )
}

export function applySavedUsageLimit<T>(rest: T, current: UsageLimitFacts | null | undefined): T {
  if (current === undefined || !rest || typeof rest !== 'object' || !('requestError' in rest)) {
    return rest
  }
  const error = isWorkerRequestError(rest.requestError) ? rest.requestError : undefined
  const saved = error?.usageLimit
  if (!error || !saved?.continues) {
    return rest
  }
  const resetsAt = current?.resetsAt ?? saved.resetsAt
  const continues = current?.continues === true
  const continuesAt = continues ? current.continuesAt : undefined
  const usageLimit: UsageLimitFacts = {
    continues,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(continuesAt !== undefined ? { continuesAt } : {}),
    ...(current?.cancelled ? { cancelled: true as const } : {})
  }
  const facts: Record<string, unknown> = { ...error.facts }
  delete facts.orcaContinues
  delete facts.continuesAt
  delete facts.resetsAt
  if (resetsAt !== undefined) {
    facts.resetsAt = new Date(resetsAt).toISOString()
  }
  if (continuesAt !== undefined) {
    facts.continuesAt = new Date(continuesAt).toISOString()
  }
  if (continues) {
    facts.orcaContinues = true
  }
  return { ...rest, requestError: { ...error, usageLimit, facts } }
}

function hasSavedUsageLimitContinue(report: string): boolean {
  try {
    const parsed: unknown = JSON.parse(report)
    if (!parsed || typeof parsed !== 'object' || !('requestError' in parsed)) {
      return false
    }
    return (
      isWorkerRequestError(parsed.requestError) &&
      parsed.requestError.usageLimit?.continues === true
    )
  } catch {
    return false
  }
}

/** Revalidates a saved usage-limit continuation against the live scheduler before reconsidering. */
export async function revalidateSavedUsageLimit(
  db: OrchestrationDb,
  dispatchId: string,
  reconsider: (revalidated: UsageLimitFacts | null) => boolean
): Promise<boolean> {
  const row = readWorkerPresence(db, dispatchId)
  if (!row?.report || !hasSavedUsageLimitContinue(row.report)) {
    return reconsider(null)
  }
  const turn = row.fence ? heldTurn(row.fence) : undefined
  const readLimit = turn ? await prepareChatWorkerUsageLimit(turn.sessionId, turn.turnItemId) : null
  const latest = readWorkerPresence(db, dispatchId)
  if (!latest || latest.generation !== row.generation || !latest.report) {
    return false
  }
  return reconsider(readLimit?.() ?? null)
}
