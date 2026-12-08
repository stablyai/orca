import type { KnowledgeSavePageInput } from '../../../shared/knowledge/knowledge-save'
import type { KnowledgeRememberInput } from '../../../shared/knowledge/knowledge-remember'
import type { KnowledgeStoreAccess } from './knowledge-store'
import { knowledgeDigest } from './knowledge-record-codec'

export function knowledgePublicationId(key: string): string {
  const bytes = Buffer.from(knowledgeDigest(key), 'hex').subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x80
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function knowledgeAutomaticFlushId(input: {
  sessionId: string
  contextKey: string
  promptItemId: string | null
}): string {
  return knowledgePublicationId(
    JSON.stringify([
      'knowledge-automatic-flush',
      input.sessionId,
      input.contextKey,
      input.promptItemId
    ])
  )
}

export function knowledgeSaveRequest(
  input: KnowledgeSavePageInput,
  access: KnowledgeStoreAccess
): KnowledgeSavePageInput & { requestId: string } {
  if (input.requestId) {
    return { ...input, requestId: input.requestId }
  }
  if (!access.memoryFlush) {
    throw new Error('Knowledge save_page requires requestId outside a host memory flush')
  }
  const title = input.title?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  if (!title) {
    throw new Error('Knowledge flush saves without requestId require a title')
  }
  return {
    ...input,
    requestId: knowledgePublicationId(
      JSON.stringify([
        'knowledge-flush-page',
        access.agentId,
        access.scope,
        access.memoryFlush.flushId,
        title
      ])
    )
  }
}

export function knowledgeRememberRequestId(
  input: KnowledgeRememberInput,
  access: KnowledgeStoreAccess
): string {
  if (input.requestId) {
    return input.requestId
  }
  if (access.memoryFlush) {
    return knowledgePublicationId(
      JSON.stringify([
        'knowledge-flush-remember',
        access.agentId,
        access.scope,
        access.memoryFlush.flushId,
        input
      ])
    )
  }
  const digest = knowledgeDigest(JSON.stringify([access.agentId, access.scope, input]))
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}
