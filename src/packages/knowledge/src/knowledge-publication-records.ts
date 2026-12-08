import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'
import { decodeKnowledgeRecord } from './knowledge-record-codec'

export function knowledgePublicationRecord(plan: KnowledgePublication, id: string) {
  if (!plan.items?.some((item) => item.id === id)) {
    throw new Error('The Knowledge publication did not revise this record')
  }
  for (const change of plan.changes.filter((item) => !item.blob && item.path.endsWith('.md'))) {
    const after = decodeKnowledgeRecord(change.path, Buffer.from(change.bytesBase64, 'base64'))
    if (after.metadata.id !== id) {
      continue
    }
    const item = plan.items.find((item) => item.id === id)
    if (item?.hash !== after.hash || item.revision !== after.metadata.revision) {
      throw new Error('Knowledge publication record bytes do not match its receipt')
    }
    const before = change.beforeBytesBase64
      ? decodeKnowledgeRecord(change.path, Buffer.from(change.beforeBytesBase64, 'base64'))
      : null
    if (before && before.metadata.id !== id) {
      throw new Error('Knowledge publication history identity mismatch')
    }
    return { change, before, after }
  }
  throw new Error('Knowledge publication record bytes are unavailable')
}
