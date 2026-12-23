import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'

// Never stored: every journal open returns an unhanded queued send to its cards.
const interrupting = new WeakMap<AgentSessionJournal, Set<string>>()

/** This send's steer uses `priority: 'now'` instead of the default `'next'`. */
export function markInterruptPriority(journal: AgentSessionJournal, clientMessageId: string): void {
  const ids = interrupting.get(journal) ?? new Set<string>()
  interrupting.set(journal, ids.add(clientMessageId))
}

/** The queue drain hands a card over under a new id. */
export function carryInterruptPriority(
  journal: AgentSessionJournal,
  from: string,
  to: string
): void {
  if (interrupting.get(journal)?.delete(from)) {
    markInterruptPriority(journal, to)
  }
}

/** Read without consuming: a handover that rebinds its child dispatches again. */
export function interruptPriorityOf(
  journal: AgentSessionJournal,
  clientMessageId: string
): { interruptPriority?: true } {
  return interrupting.get(journal)?.has(clientMessageId) ? { interruptPriority: true } : {}
}
