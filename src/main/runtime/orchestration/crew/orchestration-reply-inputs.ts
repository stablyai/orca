import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { orchestrationProjectionStaleness } from './orchestration-projection-facts'
import type { RuntimeAgentOrchestrationDependencies } from './runtime-agent-orchestration-projection'

export type OrchestrationReplyInputs = {
  /** Identity-compared tokens; one that moved since the last build means its output may differ. */
  revisions: readonly unknown[]
  /** Persisted facts changed and no reader has consumed the change yet. */
  pending: boolean
}

type Sources = Pick<RuntimeAgentOrchestrationDependencies, 'getDb' | 'getSessionRecords'> & {
  terminalBindingRevision?(): number
  mainSurfacesRevision?(): unknown
}

/** What the window graph reply polls each sync instead of rebuilding the projection: O(1) reads only. */
export function createOrchestrationReplyInputs(
  sources: Sources
): (invalidate: () => void) => OrchestrationReplyInputs {
  let watched: AgentSessionRecordReader['onRecordsChanged']
  let unwatch: (() => void) | undefined
  return (invalidate) => {
    const records = sources.getSessionRecords()
    const watch = records?.onRecordsChanged
    if (watch !== watched) {
      unwatch?.()
      watched = watch
      unwatch = watch?.(invalidate)
    }
    const db = sources.getDb()
    const facts = db?.db ? orchestrationProjectionStaleness(db) : undefined
    return {
      pending: facts?.pending ?? false,
      revisions: [
        db,
        facts?.generation,
        watched,
        // Stores that announce no commits are polled for the identity facts they do count.
        watch ? undefined : records?.senderIdentityRevision?.(),
        watch ? undefined : records?.lineageRevision?.(),
        sources.terminalBindingRevision?.(),
        sources.mainSurfacesRevision?.()
      ]
    }
  }
}
