import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'
import type { NamingRequest } from './structured-chat-naming-work'

type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>

export function structuredChatContextId(chat: AgentSessionRecord): string | null {
  return chat.providerContextBoundary?.operationId ?? null
}

export function structuredChatGenerationStillCurrent(
  store: NamingStore,
  record: AgentSessionRecord,
  automatic: boolean
): boolean {
  const current = store.getRecord(record.sessionId)
  return (
    current !== null &&
    (!automatic || current.conversationNameSource !== 'user') &&
    current.conversationName === record.conversationName &&
    structuredChatContextId(current) === structuredChatContextId(record)
  )
}

export function resolveLiveNamingRequest(
  store: NamingStore | null | undefined,
  request: NamingRequest
): NamingRequest | null {
  if (request.automatic) {
    return request
  }
  const record = store?.getRecord(request.record.sessionId)
  if (!record || structuredChatContextId(record) !== structuredChatContextId(request.record)) {
    return null
  }
  return { ...request, record }
}

/** Person-asked naming. A typed title stays until a generated name is ready to replace it. */
export function startStructuredChatNameRegenerate(args: {
  record: AgentSessionRecord
  run: (record: AgentSessionRecord, automatic: boolean) => void
}): boolean {
  args.run(args.record, false)
  return true
}

/** Atomically replace a typed or automatic title only while expected title, source, and context match. */
export async function writeGeneratedConversationName(args: {
  store: NamingStore
  record: AgentSessionRecord
  name: string
  contextId: string | null
}): Promise<AgentSessionRecord | null> {
  const { store, record, name, contextId } = args
  return store.compareAndSetConversationName(
    record.sessionId,
    name,
    record.conversationName ?? null,
    contextId,
    record.conversationNameSource === 'user' ? { replaceUserSource: true } : undefined
  )
}
