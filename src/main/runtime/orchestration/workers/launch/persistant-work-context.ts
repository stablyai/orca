import type { OrchestrationDb } from '../../db/orchestration-db'

/** Build the bounded context that every worker of a Persistant Work receives. */
export function persistantWorkContextNotes(db: OrchestrationDb, dispatchId: string): string {
  const work = db.getPersistantWorkForDispatch(dispatchId)
  if (!work) {
    return ''
  }
  const knowledge = db
    .listPersistantKnowledge(work.project)
    .slice(0, 12)
    .map((item) => `- ${item.kind}: ${item.title}\n  ${item.body}`)
    .join('\n')
  return [
    `Work: ${work.title}`,
    `Objective: ${work.objective}`,
    work.acceptance ? `Acceptance: ${work.acceptance}` : '',
    work.authority ? `Authority: ${work.authority}` : '',
    knowledge ? `Relevant knowledge:\n${knowledge}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}
