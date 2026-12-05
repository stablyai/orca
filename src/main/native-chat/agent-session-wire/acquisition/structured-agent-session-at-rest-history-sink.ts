// Writes at-rest history catch-up commits directly to a journal no provider child holds.

import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'

export function createAtRestHistorySink(
  journal: Pick<AgentSessionJournal, 'appendSteps' | 'cursor' | 'reads' | 'readInOrder'>,
  fence: number,
  beforeCommit?: () => Promise<boolean>
): StructuredAgentSessionEventSink {
  let written: Promise<{ ok: true } | { ok: false; error: unknown }> = Promise.resolve({ ok: true })
  return {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    journalHistory: () => journal,
    written: () => written,
    tryAppendTransition: (transition) => {
      const steps = transition.steps.flatMap((step) =>
        step.kind === 'settlement' ? [{ ...step, fence, ownerFence: fence }] : []
      )
      if (steps.length !== transition.steps.length) {
        return { accepted: false, reason: 'closed' }
      }
      written = written.then(async (previous) => {
        if (!previous.ok) {
          return previous
        }
        try {
          if (beforeCommit && !(await beforeCommit())) {
            return { ok: false as const, error: new Error('at-rest-source-changed') }
          }
          const result = await journal.appendSteps(steps, transition.beforeRun)
          transition.onResolved?.(result.outcomes, result)
          if (result.failure) {
            throw restoreJournalSqlFailure(result.failure)
          }
          return { ok: true as const }
        } catch (error) {
          return { ok: false as const, error }
        }
      })
      return { accepted: true }
    }
  }
}
