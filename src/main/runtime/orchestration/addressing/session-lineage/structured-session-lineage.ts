/** Resolve /clear successors from committed durable pointers on each read; clearing rewrites no callers. */

import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { peekOpenedAgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store-slot'
import { structuredWorkerHostScope } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import {
  workspaceConversationKeys,
  type AgentSessionConversationKeys
} from '../../../agent-session/records/agent-session-conversation-key-index'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

export type AgentSessionRecordReader = {
  getRecord: (sessionId: string) => AgentSessionConversationView | null
  listRecords: () => AgentSessionConversationView[]
  /** One workspace's records in `listRecords` order, from the store's index; absent on readers without
   *  one, which filter `listRecords`. */
  listRecordsInWorkspace?: (workspaceId: string) => AgentSessionConversationView[]
  isSessionUnreadable?: (sessionId: string) => boolean
  /** Absent on a store that predates tab visibility; every session then counts as open. */
  getVisibleSessionTabIndex?: () => { present: boolean; sessionIds: string[] }
  /** An open chat with no tab: started in the background or kept running past its tab's close. */
  isSessionInBackground?: (sessionId: string) => boolean
  /** Chats with an open tab, from the tab table or, before one is recorded, the saved workspace tabs. */
  listVisibleSessionIds?: () => string[]
  /** Moves when a commit changes which chats exist, where, their /clear successor or open tabs. */
  senderIdentityRevision?: () => number
  /** The sessions a committed /clear continued into this one, from the store's in-memory index. */
  listClearedFrom?: (sessionId: string) => readonly string[]
  /** The latest session a committed /clear continued into this one, in O(1) without copying. */
  latestClearedFrom?: (sessionId: string) => string | null
  /** One session's tab is gone from an index that exists; false while no index exists. */
  isSessionTabRetired?: (sessionId: string) => boolean
  /** Changes identity only when records join or leave or a /clear links them, so lookups derived from
   *  every record's lineage can be reused across other writes. */
  lineageRevision?: () => object
  /** Each commit's written or removed record ids, and whether it changed which chats have tabs;
   *  absent on a reader that can't say them. */
  onRecordsChanged?: (
    listener: (sessionIds: readonly string[], tabsChanged: boolean) => void
  ) => () => void
  /** How many records `listRecords` lists, without listing them. */
  conversationCount?: () => number
  /** The record's row as stored; a new row each time a commit writes it. */
  recordStamp?: (sessionId: string) => object | undefined
  /** The chat whose provider handle chain names a native session id, from an index the store's
   *  commits keep; readers without it scan the records. */
  providerAliasOwner?: (nativeId: string) => string | null
}

/** Null until the agent-session host is installed; callers that must see records ensure it first. */
export function readAgentSessionRecordStore(): AgentSessionRecordReader | null {
  const store = getStructuredAgentSessionHost()?.deps.store
  return store ? conversationRecordReader(store) : null
}

/** Installed host or startup-opened record store; usage and projection reads use this before chat IPC. */
export function readProjectedAgentSessionRecordStore(): AgentSessionRecordReader | null {
  const store = getStructuredAgentSessionHost()?.deps.store ?? peekOpenedAgentSessionRecordStore()
  return store ? conversationRecordReader(store) : null
}

export function conversationRecordReader(store: {
  getConversation: AgentSessionRecordReader['getRecord']
  listConversations: AgentSessionRecordReader['listRecords']
  conversationsKeyedBy?: (
    keys: AgentSessionConversationKeys,
    key: string
  ) => AgentSessionConversationView[]
  isSessionUnreadable?: AgentSessionRecordReader['isSessionUnreadable']
  getVisibleSessionTabIndex: NonNullable<AgentSessionRecordReader['getVisibleSessionTabIndex']>
  isSessionInBackground?: AgentSessionRecordReader['isSessionInBackground']
  senderIdentityRevision?: () => number
  listVisibleSessionIds?: () => string[]
  listClearedFrom?: (sessionId: string) => readonly string[]
  latestClearedFrom?: (sessionId: string) => string | null
  isSessionTabRetired?: AgentSessionRecordReader['isSessionTabRetired']
  lineageRevision?: AgentSessionRecordReader['lineageRevision']
  onRecordsChanged?: AgentSessionRecordReader['onRecordsChanged']
  conversationCount?: AgentSessionRecordReader['conversationCount']
  recordStamp?: AgentSessionRecordReader['recordStamp']
  providerAliasOwner?: AgentSessionRecordReader['providerAliasOwner']
}): AgentSessionRecordReader {
  const keyed = store.conversationsKeyedBy
  return {
    getRecord: store.getConversation,
    isSessionUnreadable: store.isSessionUnreadable,
    listRecords: store.listConversations,
    ...(keyed
      ? {
          listRecordsInWorkspace: (workspaceId: string) =>
            keyed(workspaceConversationKeys, workspaceId)
        }
      : {}),
    getVisibleSessionTabIndex: store.getVisibleSessionTabIndex,
    isSessionInBackground: store.isSessionInBackground,
    ...(store.listVisibleSessionIds ? { listVisibleSessionIds: store.listVisibleSessionIds } : {}),
    ...(store.senderIdentityRevision
      ? { senderIdentityRevision: store.senderIdentityRevision }
      : {}),
    ...(store.listClearedFrom ? { listClearedFrom: store.listClearedFrom } : {}),
    ...(store.latestClearedFrom ? { latestClearedFrom: store.latestClearedFrom } : {}),
    isSessionTabRetired: store.isSessionTabRetired,
    lineageRevision: store.lineageRevision,
    ...(store.onRecordsChanged ? { onRecordsChanged: store.onRecordsChanged } : {}),
    ...(store.conversationCount ? { conversationCount: store.conversationCount } : {}),
    ...(store.recordStamp ? { recordStamp: store.recordStamp } : {}),
    ...(store.providerAliasOwner ? { providerAliasOwner: store.providerAliasOwner } : {})
  }
}

/** The session a committed `/clear` continued this one in, if any. */
export function clearedInto(record: AgentSessionConversationView): string | null {
  const command = record.conversationCommand
  return command?.command === 'clear' && command.phase === 'committed'
    ? (command.replacementSessionId ?? null)
    : null
}

/** The session running a lineage now, its record, and every session of the lineage up to it. */
export type RunningStructuredSession = {
  readonly sessionId: string
  readonly record: AgentSessionConversationView
  readonly lineage: readonly string[]
}

/** Walked lineage and its live location; unreadable stores, missing successors and corrupt chains never prove the conversation ended. */
export type LineageRunningSession =
  | ({ kind: 'here' } & RunningStructuredSession)
  | ({ kind: 'other-host' } & RunningStructuredSession)
  | { kind: 'unverifiable'; reason: string; lineage: readonly string[] }

/** The one forward walk: which session runs `sessionId`'s conversation now. */
export function resolveLineageRunningSession(
  store: Pick<AgentSessionRecordReader, 'getRecord'> | null,
  sessionId: string
): LineageRunningSession {
  const lineage = [sessionId]
  const visited = new Set(lineage)
  if (!store) {
    return {
      kind: 'unverifiable',
      reason: 'The structured agent-session host is not installed in this runtime generation.',
      lineage
    }
  }
  let current = sessionId
  for (;;) {
    let record: AgentSessionConversationView | null
    try {
      record = store.getRecord(current)
    } catch {
      record = null
    }
    if (!record) {
      // A clear writes the successor with its pointer, so a missing record is unreadable.
      return {
        kind: 'unverifiable',
        reason: `No durable record backs structured session ${current}.`,
        lineage
      }
    }
    const next = clearedInto(record)
    if (!next) {
      const running = { sessionId: current, record, lineage }
      return structuredWorkerHostScope(record.location)
        ? { kind: 'here', ...running }
        : { kind: 'other-host', ...running }
    }
    if (visited.has(next)) {
      return {
        kind: 'unverifiable',
        reason: `The /clear lineage of structured session ${sessionId} loops back on itself.`,
        lineage
      }
    }
    visited.add(next)
    lineage.push(next)
    current = next
  }
}

/** The record running the lineage now; null when that cannot be verified. */
export function lineageLiveSession(
  store: AgentSessionRecordReader,
  sessionId: string
): AgentSessionConversationView | null {
  const running = resolveLineageRunningSession(store, sessionId)
  return running.kind === 'unverifiable' ? null : running.record
}

/** Canonical host status keys; this build-local resolver shares successful suffixes and failed verdicts. */
export function createCanonicalSessionPaneResolver(
  store: AgentSessionRecordReader | null
): (sessionId: string) => string {
  const resolve = createCanonicalSessionResolver(store)
  return (sessionId) => {
    const id = resolve(sessionId)
    return chatPaneKey(id)
  }
}

/** The session running a lineage now; the session itself when its chain can't be proved. */
export function createCanonicalSessionResolver(
  store: AgentSessionRecordReader | null
): (sessionId: string) => string {
  const resolved = new Map<string, string | null>()
  return (sessionId) => {
    let current = sessionId
    const path = new Set<string>()
    let destination: string | null = null
    for (;;) {
      if (resolved.has(current)) {
        destination = resolved.get(current) ?? null
        break
      }
      if (path.has(current)) {
        break
      }
      path.add(current)
      let record: AgentSessionConversationView | null
      try {
        record = store?.getRecord(current) ?? null
      } catch {
        record = null
      }
      if (!record) {
        break
      }
      const next = clearedInto(record)
      if (!next) {
        destination = current
        break
      }
      current = next
    }
    for (const member of path) {
      resolved.set(member, destination)
    }
    return destination ?? sessionId
  }
}

type LineageSuffix =
  | { kind: 'terminal'; sessionId: string; record: AgentSessionConversationView; here: boolean }
  | { kind: 'missing'; sessionId: string }
  | { kind: 'cycle' }

type LineageNode = { next: string | null; suffix?: LineageSuffix }

/** Discover each captured edge once; only requested lineage output is materialized per call. */
export function createLineageRunningSessionResolver(
  store: AgentSessionRecordReader | null
): (sessionId: string) => LineageRunningSession {
  const nodes = new Map<string, LineageNode>()
  const discover = (root: string): LineageSuffix => {
    const path: string[] = []
    const active = new Set<string>()
    let current = root
    let suffix: LineageSuffix
    for (;;) {
      const known = nodes.get(current)?.suffix
      if (known) {
        suffix = known
        break
      }
      if (active.has(current)) {
        suffix = { kind: 'cycle' }
        break
      }
      active.add(current)
      path.push(current)
      let record: AgentSessionConversationView | null
      try {
        record = store?.getRecord(current) ?? null
      } catch {
        record = null
      }
      if (!record) {
        nodes.set(current, { next: null })
        suffix = { kind: 'missing', sessionId: current }
        break
      }
      const next = clearedInto(record)
      nodes.set(current, { next: next || null })
      if (!next) {
        suffix = {
          kind: 'terminal',
          sessionId: current,
          record,
          here: Boolean(structuredWorkerHostScope(record.location))
        }
        break
      }
      current = next
    }
    for (const member of path) {
      nodes.get(member)!.suffix = suffix
    }
    return suffix
  }
  return (sessionId) => {
    if (!store) {
      return {
        kind: 'unverifiable',
        reason: 'The structured agent-session host is not installed in this runtime generation.',
        lineage: [sessionId]
      }
    }
    const suffix = discover(sessionId)
    const lineage: string[] = []
    const visited = suffix.kind === 'cycle' ? new Set<string>() : null
    let current: string | null = sessionId
    while (current !== null && !visited?.has(current)) {
      lineage.push(current)
      visited?.add(current)
      current = nodes.get(current)!.next
    }
    if (suffix.kind === 'terminal') {
      return {
        kind: suffix.here ? 'here' : 'other-host',
        sessionId: suffix.sessionId,
        record: suffix.record,
        lineage
      }
    }
    return {
      kind: 'unverifiable',
      reason:
        suffix.kind === 'missing'
          ? `No durable record backs structured session ${suffix.sessionId}.`
          : `The /clear lineage of structured session ${sessionId} loops back on itself.`,
      lineage
    }
  }
}
