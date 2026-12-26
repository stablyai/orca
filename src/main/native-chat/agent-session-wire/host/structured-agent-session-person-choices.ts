import { compareAgentJournalItems } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import type { AgentSessionCloudWorkers } from '../../../../shared/agent-session/lifecycle/records/agent-session-person-choices'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'

type PersonChoicesContext = {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(id: string, task: () => Promise<T>) => Promise<T>
  conversation: (id: string) => Promise<StructuredAgentSessionHostSession>
  publishStatus: (id: string) => void
}

/** What a person sets on one chat, saved with it so every device agrees. */
export function createStructuredAgentSessionPersonChoices(context: () => PersonChoicesContext) {
  return {
    /** Skip on an async question card. Only moves forward: a device that has not loaded the newest
     *  question cannot bring it back. */
    skipAsyncQuestions: async (sessionId: string, itemId: string): Promise<void> => {
      // Opening serializes on this chat too, so it runs before the write takes the slot.
      await context().conversation(sessionId)
      return context().serialize(sessionId, async () => {
        const { deps, sessions, publishStatus } = context()
        const reads = sessions.get(sessionId)?.journal.reads
        if (!reads) {
          return
        }
        const saved = deps.store.getRecord(sessionId)?.asyncQuestionsSkippedThrough
        const [previous, next] = await Promise.all([
          saved === undefined ? undefined : reads.item(saved),
          reads.item(itemId)
        ])
        if (!next || (previous && compareAgentJournalItems(previous, next) >= 0)) {
          return
        }
        await deps.store.setPersonChoice(sessionId, { kind: 'skip-async-questions', itemId })
        publishStatus(sessionId)
      })
    },
    setCloudWorkers: async (sessionId: string, value: AgentSessionCloudWorkers): Promise<void> => {
      await context().conversation(sessionId)
      return context().serialize(sessionId, async () => {
        await context().deps.store.setPersonChoice(sessionId, { kind: 'cloud-workers', value })
        context().publishStatus(sessionId)
      })
    }
  }
}
