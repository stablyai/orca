import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'

// zcode's goal-write confirmation event; the typed state is what the options read reports as the
// current goal. Pause/resume/clear produce no backend event, so the adapter journals the change
// it just made as a row here, carrying the objective the last goalSet established.

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
      (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** The typed goal row a `goalSet` event journals; nothing when the objective is unreadable. */
export function zcodeGoalSetEvents(
  providerSessionId: string,
  payload: unknown,
  at: number
): ProviderTimelineEvent[] {
  const objective = readString(readRecord(payload)?.objective)?.trim()
  if (!objective) {
    return []
  }
  return [goalRow(providerSessionId, objective, 'active', { createdAt: at, updatedAt: at }, at)]
}

/** The typed goal row a confirmed or inferred state journals. */
function goalRow(
  providerSessionId: string,
  objective: string,
  status: 'active' | 'paused',
  counters: Record<string, unknown>,
  at: number
): ProviderTimelineEvent {
  return {
    type: 'item.open',
    item: `${providerSessionId}:goal:${at}`,
    body: {
      kind: 'status',
      text: `Goal ${status === 'paused' ? 'paused' : 'set'}: ${objective}`,
      threadGoal: {
        state: 'set',
        goal: {
          objective,
          status,
          tokenBudget: typeof counters.tokenBudget === 'number' ? counters.tokenBudget : null,
          tokensUsed: typeof counters.tokensUsed === 'number' ? counters.tokensUsed : 0,
          timeUsedSeconds:
            typeof counters.timeUsedSeconds === 'number' ? counters.timeUsedSeconds : 0,
          createdAt: typeof counters.createdAt === 'number' ? counters.createdAt : at,
          updatedAt: typeof counters.updatedAt === 'number' ? counters.updatedAt : at
        }
      }
    },
    join: { thread: providerSessionId }
  }
}

/** The goal facts the last journaled goal row established; a clear leaves nothing to carry. */
export type ZcodeLastGoal = { objective: string; createdAt: number }

/**
 * The typed row for a change Orca itself made (pause/resume/clear); a pause or resume keeps the
 * objective and clock of the goal it acts on, and a clear journals the cleared state so the last
 * row wins.
 */
export function zcodeGoalChangeEvents(
  providerSessionId: string,
  change: { kind: 'status'; status: 'active' | 'paused' } | { kind: 'clear' },
  last: ZcodeLastGoal | null,
  at: number
): ProviderTimelineEvent[] {
  if (change.kind === 'clear') {
    return [
      {
        type: 'item.open',
        item: `${providerSessionId}:goal:${at}`,
        body: {
          kind: 'status',
          text: 'Goal cleared',
          threadGoal: { state: 'cleared' }
        },
        join: { thread: providerSessionId }
      }
    ]
  }
  if (!last) {
    return []
  }
  const word = change.status === 'paused' ? 'paused' : 'resumed'
  return [
    {
      type: 'item.open',
      item: `${providerSessionId}:goal:${at}`,
      body: {
        kind: 'status',
        text: `Goal ${word}: ${last.objective}`,
        threadGoal: {
          state: 'set',
          goal: {
            objective: last.objective,
            status: change.status,
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: last.createdAt,
            updatedAt: at
          }
        }
      },
      join: { thread: providerSessionId }
    }
  ]
}

/** Tracks the goal the last journaled row established, so pause/resume rows can carry it. */
export class ZcodeGoalTracker {
  private lastGoal: ZcodeLastGoal | null = null

  /** Notes the objective a `goalSet` event established. */
  noteSet(objective: string, createdAt: number): void {
    this.lastGoal = { objective, createdAt }
  }

  /** Notes a `goalSet` event's payload; nothing to carry when its objective is unreadable. */
  noteSetFromPayload(payload: unknown, createdAt: number): void {
    const objective = readGoalObjective(payload)
    if (objective) {
      this.lastGoal = { objective, createdAt }
    }
  }

  /** Events for a change Orca itself made; clears the tracked goal on a clear. When the provider
   *  confirmed a snapshot, its objective/status/counters journal instead of the inferred ones. */
  changeEvents(
    providerSessionId: string,
    change: { kind: 'status'; status: 'active' | 'paused' } | { kind: 'clear' },
    at: number,
    confirmed?: { goal: Record<string, unknown> | null }
  ): ProviderTimelineEvent[] {
    const confirmedGoal = confirmed?.goal ?? null
    if (confirmedGoal !== null) {
      const objective = readGoalObjective(confirmedGoal)
      if (!objective) {
        return []
      }
      const status = readGoalStatus(confirmedGoal) ?? statusOfChange(change)
      this.lastGoal = {
        objective,
        createdAt: typeof confirmedGoal.createdAt === 'number' ? confirmedGoal.createdAt : at
      }
      return [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readRecord already narrowed this to a record.
        goalRow(providerSessionId, objective, status, confirmedGoal as Record<string, unknown>, at)
      ]
    }
    const events = zcodeGoalChangeEvents(providerSessionId, change, this.lastGoal, at)
    if (change.kind === 'clear') {
      this.lastGoal = null
    }
    return events
  }
}

function statusOfChange(
  change: { kind: 'status'; status: 'active' | 'paused' } | { kind: 'clear' }
): 'active' | 'paused' {
  return change.kind === 'status' && change.status === 'paused' ? 'paused' : 'active'
}

function readGoalStatus(goal: Record<string, unknown>): 'active' | 'paused' | null {
  const value = goal.status
  return value === 'active' || value === 'paused' ? value : null
}

export function readGoalObjective(payload: unknown): string | null {
  const value =
    typeof payload === 'object' && payload !== null && 'objective' in payload
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session events own this payload shape.
        (payload as { objective?: unknown }).objective
      : null
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
