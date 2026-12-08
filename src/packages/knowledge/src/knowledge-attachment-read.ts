import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { KnowledgeQuery } from '../../../shared/knowledge/knowledge-query'
import type { KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeRecordEvidence } from './knowledge-annotations'
import { resolveKnowledgeEvidence } from './knowledge-evidence'
import { visitKnowledgeFile } from './knowledge-files'

export async function readKnowledgeAttachment(
  root: string,
  scope: KnowledgeScope,
  catalog: KnowledgeCatalog,
  input: Extract<KnowledgeQuery, { operation: 'attachment' }>
): Promise<unknown> {
  const record = catalog.current.find((record) => record.metadata.id === input.id)
  if (!record || !record.hash.startsWith(input.expectedHash)) {
    throw new Error('Knowledge attachment record is unavailable or changed')
  }
  const citation = knowledgeRecordEvidence(record.metadata)[input.evidenceIndex]
  if (!citation) {
    throw new Error('Knowledge attachment reference is unavailable on this record')
  }
  const partition = join(
    root,
    scope.visibility === 'private' ? 'private' : `conversations/${scope.sessionId}`
  )
  const source = await resolveKnowledgeEvidence(partition, citation)
  const hash = createHash('sha256')
  const chunks: Buffer[] = []
  let offset = 0
  const size = await visitKnowledgeFile(
    partition,
    source.path,
    Number.MAX_SAFE_INTEGER,
    (bytes) => {
      hash.update(bytes)
      const start = Math.max(0, input.offset - offset)
      const end = Math.min(bytes.length, input.offset + input.maxBytes - offset)
      if (end > start) {
        chunks.push(Buffer.from(bytes.subarray(start, end)))
      }
      offset += bytes.length
    }
  )
  if (hash.digest('hex') !== source.sha256 || input.offset > size) {
    throw new Error('Knowledge attachment changed or its offset is outside the retained file')
  }
  const bytes = Buffer.concat(chunks)
  return {
    record: { id: record.metadata.id, revision: record.metadata.revision, hash: record.hash },
    sha256: source.sha256,
    ...(typeof source.filename === 'string' ? { filename: source.filename } : {}),
    ...(typeof source.mediaType === 'string' ? { mediaType: source.mediaType } : {}),
    size,
    offset: input.offset,
    bytesBase64: bytes.toString('base64'),
    nextOffset: input.offset + bytes.length < size ? input.offset + bytes.length : null
  }
}
