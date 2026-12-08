import type {
  KnowledgePublication,
  KnowledgePublicationReceipt
} from '../../../shared/knowledge/knowledge-publication'
import { sameKnowledgeScope } from '../../../shared/knowledge/knowledge-record'

export function assertKnowledgeGuardRestoration(
  plan: KnowledgePublication,
  read: (
    requestId: string
  ) => { plan: KnowledgePublication; receipt: KnowledgePublicationReceipt } | null
): void {
  if (!plan.guards.some((guard) => guard.state === 'restored')) {
    return
  }
  const original = plan.undoOfRequestId ? read(plan.undoOfRequestId) : null
  if (
    plan.operation !== 'supersede_undo' ||
    original?.receipt.state !== 'published' ||
    original.plan.operation !== 'supersede' ||
    !sameKnowledgeScope(original.plan.scope, plan.scope) ||
    plan.guards.some(
      (guard) =>
        !original.plan.guards.some(
          (source) => source.id === guard.id && source.state === 'superseded'
        )
    )
  ) {
    throw new Error('Only a published, scoped supersede undo may release supersession guards')
  }
}
