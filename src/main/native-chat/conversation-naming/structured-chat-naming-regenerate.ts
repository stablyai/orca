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

/** Drop a typed title only after a name exists. Put it back when the compare-and-set misses. */
export async function writeGeneratedConversationName(args: {
  store: NamingStore
  record: AgentSessionRecord
  name: string
  contextId: string | null
}): Promise<AgentSessionRecord | null> {
  const { store, record, name, contextId } = args
  let expected = record.conversationName ?? null
  const typed = record.conversationNameSource === 'user' ? record.conversationName : undefined
  if (typed) {
    const { applied } = await store.setUserConversationName(record.sessionId, typed, 'release')
    if (!applied) {
      return null
    }
    expected = null
  }
  const restore = async () => {
    if (!typed) {
      return
    }
    const current = store.getRecord(record.sessionId)
    if (
      current &&
      current.conversationName === undefined &&
      current.conversationNameSource !== 'user'
    ) {
      await store.setUserConversationName(record.sessionId, typed, 'rename')
    }
  }
  try {
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      name,
      expected,
      contextId
    )
    if (!named) {
      await restore()
    }
    return named
  } catch (error) {
    // A failed restore still reports the compare-and-set error. The slot stays empty only if both fail.
    await restore().catch(() => undefined)
    throw error
  }
}
