import { createHash } from 'node:crypto'
import {
  knowledgeEnvelopeSchema,
  type KnowledgeEnvelope,
  type KnowledgeRecord
} from '../../../shared/knowledge/knowledge-record'
import { parseKnowledgeYaml, serializeKnowledgeYaml } from './knowledge-yaml'

export const KNOWLEDGE_RECORD_MAX_BYTES = 5_000_000

export function knowledgeDigest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function decodeKnowledgeRecord(path: string, bytes: Uint8Array): KnowledgeRecord {
  if (bytes.byteLength > KNOWLEDGE_RECORD_MAX_BYTES) {
    throw new Error('Knowledge record exceeds 5,000,000 bytes')
  }
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const opening = /^---\r?\n/.exec(raw)
  if (!opening) {
    throw new Error('Knowledge record must begin with YAML frontmatter')
  }
  const remainder = raw.slice(opening[0].length)
  const closing = /^---(?:\r?\n|$)/m.exec(remainder)
  if (!closing) {
    throw new Error('Knowledge record frontmatter is not closed')
  }
  const metadata = knowledgeEnvelopeSchema.parse(
    parseKnowledgeYaml(remainder.slice(0, closing.index))
  )
  return {
    path,
    metadata,
    body: remainder.slice(closing.index + closing[0].length),
    raw,
    hash: knowledgeDigest(bytes)
  }
}

export function encodeKnowledgeRecord(metadata: KnowledgeEnvelope, body: string): string {
  const validated = knowledgeEnvelopeSchema.parse(metadata)
  const raw = `---\n${serializeKnowledgeYaml(validated)}---\n${body}`
  if (Buffer.byteLength(raw) > KNOWLEDGE_RECORD_MAX_BYTES) {
    throw new Error('Knowledge record exceeds 5,000,000 bytes')
  }
  return raw
}
