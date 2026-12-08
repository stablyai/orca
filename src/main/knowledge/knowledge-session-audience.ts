import { createHash } from 'node:crypto'
import { knowledgeScopeSchema } from '../../shared/knowledge/knowledge-record'
import type { KnowledgeMemoryAudience } from '../../shared/knowledge/knowledge-worker-protocol'
import { actsForOwner, type BotRequestAsker } from '../../shared/bots/bot-acts-for'

export type KnowledgeSessionFacts = {
  botId: string
  sessionId: string
  rootSessionId: string
  conversationAskers: readonly BotRequestAsker[]
  turnAskers: readonly BotRequestAsker[]
  turnKey: string | null
  workerStamp?: string | null
  pairedTypist: boolean
  readOnly: boolean
}

// Stable partition UUIDs also cover legacy Orca session IDs that were not UUIDs.
export function knowledgeConversationId(rootSessionId: string): string {
  if (
    knowledgeScopeSchema.safeParse({ visibility: 'conversation', sessionId: rootSessionId }).success
  ) {
    return rootSessionId
  }
  const hex = createHash('sha256')
    .update(`orca-knowledge-conversation:${rootSessionId}`)
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function knowledgeAudienceOf(facts: KnowledgeSessionFacts): KnowledgeMemoryAudience {
  const owner =
    !facts.readOnly &&
    !facts.pairedTypist &&
    facts.turnKey !== null &&
    actsForOwner(facts.conversationAskers) &&
    actsForOwner(facts.turnAskers) &&
    facts.workerStamp === undefined
  return owner
    ? { kind: 'owner-private', botId: facts.botId, sessionId: facts.sessionId }
    : {
        kind: 'conversation',
        botId: facts.botId,
        sessionId: knowledgeConversationId(facts.rootSessionId),
        sessionKey: facts.rootSessionId
      }
}
