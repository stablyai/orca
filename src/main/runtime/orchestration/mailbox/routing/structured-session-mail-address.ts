/**
 * A structured agent session as a mail address: `orca_session_id:<id>`, the Orca-minted id every agent is
 * told is its public address. Recipient routing and pointer delivery both read these rules off the
 * durable session record, so the two can never disagree about which sessions mail can reach.
 *
 * The address names a conversation, not one session of it: any session of a `/clear` lineage names
 * the lineage root's address (`canonicalOrcaSessionId`), and mail reaches the lineage's live session.
 *
 * A released lease does not end a session: the host stops an idle chat's agent, and the send that
 * points its mail starts it again. For mail, a conversation has ended only when its chat was closed.
 */

import type { SessionPartyReader } from '../../addressing/session-party-reader'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '#shared/orchestration/orchestration-session-caller-codes'
import { OrchestrationError } from '../../orchestration-error'
import {
  resolveOrcaSessionParty,
  type OrchestrationSessionParty
} from '../../addressing/orchestration-party'
import {
  createLineageRunningSessionResolver,
  resolveLineageRunningSession,
  type LineageRunningSession,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'

export type OrcaAgentSessionLookup =
  | { kind: 'found'; record: AgentSessionConversationView }
  /** The id is a provider's own session id, which rotates on `/clear`; this names the Orca id. */
  | { kind: 'provider-id'; orcaSessionId: string }
  | { kind: 'unknown' }

export function lookupOrcaAgentSession(
  store: AgentSessionRecordReader,
  id: string
): OrcaAgentSessionLookup {
  const record = store.getRecord(id)
  if (record) {
    return { kind: 'found', record }
  }
  // The store's commit-kept alias index answers without walking the history.
  const owner = store.providerAliasOwner
    ? store.providerAliasOwner(id)
    : (store
        .listRecords()
        .find((candidate) =>
          candidate.providerHandleChain.some(({ handle }) => handle.nativeId === id)
        )?.sessionId ?? null)
  return owner ? { kind: 'provider-id', orcaSessionId: owner } : { kind: 'unknown' }
}

export type StructuredSessionMailReach =
  /** `session` is the conversation's live session, the one its mail reaches now. */
  | { kind: 'reachable'; session: AgentSessionConversationView }
  | { kind: 'other-host' }
  /** The lineage names a session with no record, or loops: not being able to look, not an end. */
  | { kind: 'unverifiable'; reason: string }
  | {
      kind: 'ended'
      reason: 'closed' | 'worker-identity-lost'
      session: AgentSessionConversationView
    }

/** Whether mail to `record`'s conversation can reach the session that runs it now. */
export function structuredSessionMailReach(
  store: AgentSessionRecordReader,
  record: AgentSessionConversationView,
  db: SessionPartyReader | null | undefined,
  canonicalStore?: Parameters<typeof resolveOrcaSessionParty>[2]
): StructuredSessionMailReach {
  return deriveStructuredSessionMailReach(
    resolveLineageRunningSession(store, record.sessionId),
    (id) => Boolean(addressableSessionParty(id, db, canonicalStore)),
    sessionTabVisibility(store)
  )
}

/** Which sessions a person closed the tab of, as a reach check reads it. */
export function sessionTabClosedCheck(store: AgentSessionRecordReader): (id: string) => boolean {
  const place = sessionTabPlaceCheck(store)
  return (id) => place(id) === 'closed'
}

/** A chat in a tab, sent to the background (no tab, still open), or closed by a person. */
export type SessionTabPlace = 'tab' | 'background' | 'closed'

/** Where each chat is, asked per session: one keyed question per check, never every visible tab.
 *  On a store that predates tab visibility every chat is in a tab. */
export function sessionTabPlaceCheck(
  store: AgentSessionRecordReader
): (id: string) => SessionTabPlace {
  const retired = store.isSessionTabRetired
  const visible = retired ? undefined : store.getVisibleSessionTabIndex?.()
  const tabbed = retired
    ? (id: string) => !retired(id)
    : visible?.present
      ? (id: string) => visible.sessionIds.includes(id)
      : () => true
  return (id) =>
    tabbed(id) ? 'tab' : store.isSessionInBackground?.(id) === true ? 'background' : 'closed'
}

function sessionTabVisibility(
  store: AgentSessionRecordReader
): () => { present: boolean; isListed: (id: string) => boolean } {
  return () => {
    const closed = sessionTabClosedCheck(store)
    return { present: true, isListed: (id) => !closed(id) }
  }
}

/** Lineage walks and party resolutions shared by every reach check of one synchronous pass over many
 *  chats. It holds no rows and is dropped with the pass; nothing it answers outlives an await. */
export type StructuredSessionReachContext = {
  running: (sessionId: string) => LineageRunningSession
  addressable: (id: OrcaSessionId) => boolean
}

export function createStructuredSessionReachContext(
  store: AgentSessionRecordReader | null,
  db: SessionPartyReader | null | undefined
): StructuredSessionReachContext {
  const parties = new Map<string, boolean>()
  return {
    running: createLineageRunningSessionResolver(store),
    addressable: (id) => {
      const known = parties.get(id)
      if (known !== undefined) {
        return known
      }
      const addressable = Boolean(addressableSessionParty(id, db))
      parties.set(id, addressable)
      return addressable
    }
  }
}

/** `structuredSessionMailReach` through a pass's shared context: the same verdicts, each walk and party
 *  resolved once per pass. */
export function structuredSessionMailReachWith(
  context: StructuredSessionReachContext,
  store: AgentSessionRecordReader,
  record: AgentSessionConversationView
): StructuredSessionMailReach {
  return deriveStructuredSessionMailReach(
    context.running(record.sessionId),
    context.addressable,
    sessionTabVisibility(store)
  )
}

/** Read-only target admission, shared with consumers holding committed source facts. */
export function deriveStructuredSessionMailReach(
  running: LineageRunningSession,
  addressable: (id: OrcaSessionId) => boolean,
  visibility: () => { present: boolean; isListed: (id: string) => boolean } | undefined
): StructuredSessionMailReach {
  if (running.kind === 'unverifiable') {
    return { kind: 'unverifiable', reason: running.reason }
  }
  if (running.kind === 'other-host') {
    return { kind: 'other-host' }
  }
  const live = running.record
  if (isOrcaSessionId(live.sessionId) && !addressable(live.sessionId)) {
    // Lost worker identity cannot act through the caller resolver and therefore cannot read mail.
    return { kind: 'ended', reason: 'worker-identity-lost', session: live }
  }
  const visible = visibility()
  if (visible?.present && !visible.isListed(live.sessionId)) {
    // Do not revive chats a person closed into invisible turns; their mail waits.
    return { kind: 'ended', reason: 'closed', session: live }
  }
  return { kind: 'reachable', session: live }
}

/** Exclude only proven lost worker identity, which the party resolver refuses in every role. */
export function addressableSessionParty(
  sessionId: OrcaSessionId,
  db: SessionPartyReader | null | undefined,
  store?: Parameters<typeof resolveOrcaSessionParty>[2]
): OrchestrationSessionParty | null {
  try {
    return resolveOrcaSessionParty(sessionId, db, store)
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === CODES.notLive) {
      return null
    }
    throw error
  }
}

// A lost worker has no addressable party. Don't consult this host for a foreign or unverifiable chat.
export function localSessionParty(
  running: LineageRunningSession,
  parties: SessionPartyReader,
  store: AgentSessionRecordReader
) {
  return running.kind === 'here' && isOrcaSessionId(running.sessionId)
    ? addressableSessionParty(running.sessionId, parties, store)
    : undefined
}
