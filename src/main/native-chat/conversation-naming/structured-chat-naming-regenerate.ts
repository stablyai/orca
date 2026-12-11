import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'
import type { NamingRequest } from './structured-chat-naming-work'
import type { CompareAndSetConversationNameOptions } from '../../runtime/agent-session/records/agent-session-record-conversation-name'

type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>

export function structuredChatContextId(chat: AgentSessionRecord): string | null {
  return chat.providerContextBoundary?.operationId ?? null
}

export function structuredChatGenerationStillCurrent(
  store: NamingStore,
  record: AgentSessionRecord,
  automatic: boolean,
  userNameRevision?: number,
  currentUserNameRevision?: number
): boolean {
  const current = store.getRecord(record.sessionId)
  return (
    current !== null &&
    (userNameRevision === undefined || userNameRevision === (currentUserNameRevision ?? 0)) &&
    (!automatic || current.conversationNameSource !== 'user') &&
    current.conversationName === record.conversationName &&
    structuredChatContextId(current) === structuredChatContextId(record)
  )
}

export function resolveLiveNamingRequest(
  store: NamingStore | null | undefined,
  request: NamingRequest,
  currentUserNameRevision?: number
): NamingRequest | null {
  if (request.automatic) {
    return request
  }
  const record = store?.getRecord(request.record.sessionId)
  if (!record || structuredChatContextId(record) !== structuredChatContextId(request.record)) {
    return null
  }
  if (
    request.userNameRevision !== undefined &&
    request.userNameRevision !== (currentUserNameRevision ?? 0)
  ) {
    return null
  }
  const userTitleChanged =
    record.conversationNameSource === 'user' &&
    (request.record.conversationNameSource !== 'user' ||
      record.conversationName !== request.record.conversationName)
  if (userTitleChanged) {
    return null
  }
  return { ...request, record }
}

/** Person-asked naming. A typed title stays until a generated name is ready to replace it. */
export function isStructuredChatNamingApplicable(
  deps: Pick<StructuredChatNamingDeps, 'getStore' | 'getSettings'>,
  request: NamingRequest
): boolean {
  const store = deps.getStore()
  return (
    !!store &&
    structuredChatGenerationStillCurrent(
      store,
      request.record,
      request.automatic,
      request.userNameRevision,
      store.userNameRevision?.(request.record.sessionId)
    ) &&
    (!request.automatic || deps.getSettings().nativeChatAutoName !== false)
  )
}

export function startStructuredChatNameRegenerate(args: {
  record: AgentSessionRecord
  run: (record: AgentSessionRecord, automatic: boolean) => void
}): boolean {
  args.run(args.record, false)
  return true
}

/** Atomically replace a typed or automatic title only while expected title, source, revision, and context match. */
export async function writeGeneratedConversationName(args: {
  store: NamingStore
  record: AgentSessionRecord
  name: string
  contextId: string | null
  expectedUserNameRevision?: number
}): Promise<AgentSessionRecord | null> {
  const { store, record, name, contextId, expectedUserNameRevision } = args
  const options: CompareAndSetConversationNameOptions = {
    ...(record.conversationNameSource === 'user' ? { replaceUserSource: true } : {}),
    ...(expectedUserNameRevision !== undefined ? { expectedUserNameRevision } : {})
  }
  return store.compareAndSetConversationName(
    record.sessionId,
    name,
    record.conversationName ?? null,
    contextId,
    options.replaceUserSource || options.expectedUserNameRevision !== undefined
      ? options
      : undefined
  )
}
