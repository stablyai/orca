import {
  isAgentSessionProviderConversationTitle,
  normalizeAgentSessionConversationName,
  type AgentSessionProviderConversationTitle
} from '../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** Names are durable metadata, not ownership; normalize without contending on the writer fence. */
export function setAgentSessionRecordConversationName(
  record: AgentSessionRecord,
  name: string | null,
  now: number
): AgentSessionRecord {
  const normalized = name === null ? null : normalizeAgentSessionConversationName(name)
  if ((record.conversationName ?? null) === normalized) {
    return record
  }
  const next = { ...record, updatedAt: now }
  if (normalized === null) {
    delete next.conversationName
    return next
  }
  next.conversationName = normalized
  return next
}

/** How a user's name write lands: `rename` always wins; `legacy-alias` (a window's tab rename
 *  from before names were saved here) only replaces a name Orca chose, so a late or replayed
 *  upload never overwrites a rename the user made since. `release` drops a user name the chat
 *  still bears as `name`, handing it back to automatic naming. */
export type AgentSessionUserNameWrite = 'rename' | 'legacy-alias' | 'release'

export type AgentSessionUserNameExpectation = {
  expectedName?: string | null
  expectedNameSource?: 'user' | null
}

export type SetAgentSessionUserName = (
  sessionId: string,
  name: string,
  write: AgentSessionUserNameWrite,
  onApplied?: (record: AgentSessionRecord) => void,
  expectation?: AgentSessionUserNameExpectation
) => Promise<{ name: string | null; applied: boolean; changed?: boolean } | null>

export type SetAgentSessionStoreUserName = (
  sessionId: string,
  name: string,
  write: AgentSessionUserNameWrite,
  expectation?: AgentSessionUserNameExpectation
) => Promise<{ record: AgentSessionRecord; applied: boolean; changed: boolean }>

export function setAgentSessionRecordUserName(
  record: AgentSessionRecord,
  name: string,
  write: AgentSessionUserNameWrite,
  now: number,
  expectation?: AgentSessionUserNameExpectation
): { record: AgentSessionRecord; applied: boolean; changed: boolean } {
  const normalized = normalizeAgentSessionConversationName(name)
  if (write === 'release') {
    const released = releaseAgentSessionRecordUserName(record, name, now)
    return { record: released, applied: released !== record, changed: released !== record }
  }
  if (
    normalized === null ||
    (write === 'legacy-alias' && record.conversationNameSource === 'user')
  ) {
    return { record, applied: false, changed: false }
  }
  if (record.conversationName === normalized && record.conversationNameSource === 'user') {
    return { record, applied: true, changed: false }
  }
  if (
    record.conversationNameSource === 'user' &&
    ((expectation?.expectedName !== undefined &&
      (record.conversationName ?? null) !== expectation.expectedName) ||
      (expectation?.expectedNameSource !== undefined &&
        record.conversationNameSource !== expectation.expectedNameSource))
  ) {
    return { record, applied: false, changed: false }
  }
  return {
    record: {
      ...record,
      conversationName: normalized,
      conversationNameSource: 'user',
      updatedAt: now
    },
    applied: true,
    changed: true
  }
}

/** Provider-reported metadata, like names: normalize without contending on the writer fence. */
export function setAgentSessionRecordProviderConversationTitle(
  record: AgentSessionRecord,
  value: AgentSessionProviderConversationTitle | null,
  now: number,
  expectedProvider?: string
): AgentSessionRecord {
  const title = value ? normalizeAgentSessionConversationName(value.title) : null
  const nextValue = value && title ? { providerSessionId: value.providerSessionId, title } : null
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  if (
    nextValue &&
    (!isAgentSessionProviderConversationTitle(nextValue) ||
      head?.nativeId !== nextValue.providerSessionId ||
      (expectedProvider !== undefined && record.provider !== expectedProvider))
  ) {
    return record
  }
  const cur = record.providerConversationTitle
  if (cur?.providerSessionId === nextValue?.providerSessionId && cur?.title === nextValue?.title) {
    return record
  }
  const next = { ...record, updatedAt: now }
  if (nextValue === null) {
    delete next.providerConversationTitle
    return next
  }
  next.providerConversationTitle = nextValue
  return next
}

/** Only while the chat still bears `name`, so a rename the user made since stays. */
function releaseAgentSessionRecordUserName(
  record: AgentSessionRecord,
  name: string,
  now: number
): AgentSessionRecord {
  if (record.conversationNameSource !== 'user' || record.conversationName !== name) {
    return record
  }
  const { conversationName: _name, conversationNameSource: _source, ...rest } = record
  return { ...rest, updatedAt: now }
}

export async function setAgentSessionRecordUserNameThrough(
  mutate: (
    apply: (record: AgentSessionRecord) => AgentSessionRecord
  ) => Promise<AgentSessionRecord>,
  name: string,
  write: AgentSessionUserNameWrite,
  expectation?: AgentSessionUserNameExpectation
): Promise<{ record: AgentSessionRecord; applied: boolean; changed: boolean }> {
  let applied = false
  let changed = false
  const record = await mutate((current) => {
    const result = setAgentSessionRecordUserName(current, name, write, Date.now(), expectation)
    applied = result.applied
    changed = result.changed
    return result.record
  })
  return { record, applied, changed }
}

export type CompareAndSetConversationNameOptions = {
  replaceUserSource?: boolean
  expectedUserNameRevision?: number
}

export function createNameIfCurrentCommand(
  name: string | null,
  expected?: string | null,
  contextId: string | null = null,
  options?: CompareAndSetConversationNameOptions
): {
  kind: 'name-if-current'
  name: string | null
  expected?: string | null
  contextId: string | null
  options?: CompareAndSetConversationNameOptions
  now: number
} {
  return { kind: 'name-if-current', name, expected, contextId, options, now: Date.now() }
}

export function applyCompareAndSetAgentSessionRecordName(
  record: AgentSessionRecord,
  name: string | null,
  expected: string | null | undefined,
  contextId: string | null,
  now: number,
  options?: CompareAndSetConversationNameOptions
): AgentSessionRecord | null {
  const sourceMatches = options?.replaceUserSource
    ? record.conversationNameSource === 'user'
    : record.conversationNameSource !== 'user'
  if (
    !sourceMatches ||
    (expected !== undefined && (record.conversationName ?? null) !== expected) ||
    (record.providerContextBoundary?.operationId ?? null) !== contextId
  ) {
    return null
  }
  if (options?.replaceUserSource) {
    const { conversationNameSource: _source, ...withoutUserSource } = record
    return setAgentSessionRecordConversationName(
      { ...withoutUserSource, updatedAt: now },
      name,
      now
    )
  }
  return setAgentSessionRecordConversationName(record, name, now)
}

/** Automatic naming's write: applies only while the name is still `expected` and the user has not
 *  named the conversation, so a stale generation never replaces a rename — even one back to the
 *  same text. */
export async function compareAndSetAgentSessionRecordName(
  mutate: (
    apply: (record: AgentSessionRecord) => AgentSessionRecord
  ) => Promise<AgentSessionRecord>,
  name: string | null,
  expected: string | null | undefined,
  contextId: string | null = null,
  options?: CompareAndSetConversationNameOptions
): Promise<AgentSessionRecord | null> {
  let matched = false
  const record = await mutate((current) => {
    const next = applyCompareAndSetAgentSessionRecordName(
      current,
      name,
      expected,
      contextId,
      Date.now(),
      options
    )
    matched = next !== null
    return next ?? current
  })
  return matched ? record : null
}

export type CompareAndSetConversationName = (
  sessionId: string,
  name: string | null,
  expected?: string | null,
  contextId?: string | null,
  options?: CompareAndSetConversationNameOptions
) => Promise<AgentSessionRecord | null>
