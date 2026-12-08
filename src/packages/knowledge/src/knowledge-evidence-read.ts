import { knowledgeRecordEvidence } from './knowledge-annotations'
import { join } from 'node:path'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { resolveKnowledgeEvidence } from './knowledge-evidence'
import { readKnowledgeTextWindow } from './knowledge-files'

export async function readKnowledgeEvidencePassage(
  root: string,
  scope: KnowledgeScope,
  catalog: KnowledgeCatalog,
  input: Extract<KnowledgeQuery, { operation: 'evidence_read' }>
): Promise<unknown> {
  const record = catalog.current.find((item) => item.metadata.id === input.id)
  if (!record || !record.hash.startsWith(input.expectedHash)) {
    throw new Error('Knowledge evidence record is unavailable or changed; read it again')
  }
  const citation = knowledgeRecordEvidence(record.metadata)[input.evidenceIndex]
  if (!citation) {
    throw new Error('Knowledge evidence citation is unavailable on this record')
  }
  const partition = join(
    root,
    scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
  )
  const source = await resolveKnowledgeEvidence(partition, citation)
  const window = await readKnowledgeTextWindow(
    partition,
    source.path,
    source.sha256,
    input.offset,
    input.maxChars
  )
  return {
    record: { id: record.metadata.id, revision: record.metadata.revision, hash: record.hash },
    source: { path: source.path, sha256: source.sha256, attribution: source.attribution },
    evidenceIndex: input.evidenceIndex,
    ...window,
    verification: { hashMatches: true }
  }
}
