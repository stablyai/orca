import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { AgentSenderPrincipal } from './agent-sender-principals'
import type { Dependencies } from './runtime-agent-sender-dependencies'
import type { AgentSenderPane } from './agent-sender-live-panes'
import type { AgentSenderRefreshGate, PreparedGenerationRead } from './agent-sender-refresh-gate'
import { readAgentSenderSessions } from './agent-sender-chat-sessions'
import {
  buildChatSenderKey,
  buildTerminalSenderKey,
  buildTerminalSenderScope,
  stripDispatchActorRows
} from './agent-sender-terminal-scope'
import type { AgentSenderAssociation } from '../../../shared/orchestration/mailbox/agent-sender-associations'
import {
  type AgentSenderPublisher,
  sameAgentSenderKey as same,
  type AgentSenderScope
} from './runtime-agent-sender-publication'
import type {
  AgentSenderHistoryWork,
  AgentSenderWorkerHistory,
  AgentSenderWorkers
} from './runtime-agent-sender-worker-history'

export type PreparedAgentSenderTerminalSnapshot =
  | {
      readonly db: OrchestrationDb | null
      readonly kind: 'fastHit'
      readonly checked: ReturnType<AgentSenderRefreshGate['check']>
    }
  | {
      readonly db: OrchestrationDb | null
      readonly kind: 'prepared'
      readonly checked: ReturnType<AgentSenderRefreshGate['check']>
      readonly preparedGeneration: PreparedGenerationRead
      readonly panes: Map<string, AgentSenderPane & { original: boolean }>
      readonly terminalKey: unknown[]
      readonly terminalChanged: boolean
      readonly workers: AgentSenderWorkers
      readonly workersError?: unknown
    }
  | {
      readonly db: OrchestrationDb | null
      readonly kind: 'error'
      readonly error: unknown
    }

/**
 * Prepares the DB-backed terminal sender snapshot during `withPreparedPublication`'s async phase
 * so synchronous `build()` executes with zero SQLite reads. Errors are captured so `build()`'s
 * fallback handling processes them rather than rejecting early if a consumer bails out.
 */
export function prepareAgentSenderTerminalSnapshot(params: {
  db: OrchestrationDb | null
  install: boolean
  deps: Dependencies
  gate: AgentSenderRefreshGate
  workerHistory: AgentSenderWorkerHistory
  work: AgentSenderHistoryWork
  terminalKey: unknown[]
  failedKey: unknown[]
  livePanes: () => Map<string, AgentSenderPane & { original: boolean }>
  onGenerationRead: () => void
  onHistoryRead: () => void
}): PreparedAgentSenderTerminalSnapshot {
  try {
    const checked = params.gate.check(
      params.deps,
      params.db,
      params.install,
      params.failedKey.length > 0
    )
    if (checked.terminalFastHit) {
      return { db: params.db, kind: 'fastHit', checked }
    }
    const preparedGeneration = params.gate.prepareGeneration(
      params.db,
      params.install,
      checked.dbTriggersUnchanged,
      params.onGenerationRead
    )
    const panes = params.livePanes()
    const terminalKey = buildTerminalSenderKey(
      preparedGeneration.generation?.history,
      preparedGeneration.generation?.principals,
      checked.pairing,
      checked.peerFingerprint,
      panes
    )
    const terminalChanged =
      !same(terminalKey, params.terminalKey) && !same(terminalKey, params.failedKey)
    let workers: AgentSenderWorkers = { workers: [], remote: [] }
    let workersError: unknown
    if (terminalChanged && params.db) {
      try {
        params.onHistoryRead()
        workers = params.workerHistory.read(params.db, [...panes.values()], params.work)
      } catch (error) {
        workersError = error
      }
    }
    return {
      db: params.db,
      kind: 'prepared',
      checked,
      preparedGeneration,
      panes,
      terminalKey,
      terminalChanged,
      workers,
      ...(workersError !== undefined ? { workersError } : {})
    }
  } catch (error) {
    return { db: params.db, kind: 'error', error }
  }
}

export type ResolvedTerminalInputs = {
  generation: { history: string; principals: string } | null
  panes: Map<string, AgentSenderPane & { original: boolean }>
  terminalKey: unknown[]
  terminalChanged: boolean
  preparedWorkers?: { workers: AgentSenderWorkers; error?: unknown }
}

export function resolveAgentSenderTerminalInputs(params: {
  snapshot: PreparedAgentSenderTerminalSnapshot | undefined
  db: OrchestrationDb | null
  install: boolean
  checked: ReturnType<AgentSenderRefreshGate['check']>
  gate: AgentSenderRefreshGate
  terminalKey: unknown[]
  failedKey: unknown[]
  livePanes: () => Map<string, AgentSenderPane & { original: boolean }>
  onGenerationRead: () => void
}): ResolvedTerminalInputs {
  const { snapshot, db, install, checked, gate } = params
  if (snapshot?.kind === 'prepared') {
    gate.commitGeneration(checked.inTransaction, snapshot.preparedGeneration)
    return {
      generation: snapshot.preparedGeneration.generation,
      panes: snapshot.panes,
      terminalKey: snapshot.terminalKey,
      terminalChanged: snapshot.terminalChanged,
      preparedWorkers: {
        workers: snapshot.workers,
        ...('workersError' in snapshot ? { error: snapshot.workersError } : {})
      }
    }
  }
  const generation = gate.readGeneration(
    db,
    install,
    checked.dbTriggersUnchanged,
    checked.inTransaction,
    params.onGenerationRead
  )
  const panes = params.livePanes()
  const terminalKey = buildTerminalSenderKey(
    generation?.history,
    generation?.principals,
    checked.pairing,
    checked.peerFingerprint,
    panes
  )
  return {
    generation,
    panes,
    terminalKey,
    terminalChanged: !same(terminalKey, params.terminalKey) && !same(terminalKey, params.failedKey)
  }
}

function applyPreparedPrincipals(params: {
  db: OrchestrationDb
  principalsGeneration: string
  principalsRead: string
  pairing: number
  cachedPairing: number
  preparedPrincipals: { values: AgentSenderPrincipal[] } | { error: unknown } | undefined
  gate: AgentSenderRefreshGate
}): { principals: AgentSenderPrincipal[]; principalsRead: string; pairing: number } | null {
  if (
    params.principalsGeneration === params.principalsRead &&
    params.pairing === params.cachedPairing
  ) {
    params.gate.notePrincipalsUnchanged(params.db)
    return null
  }
  const prepared = params.preparedPrincipals
  if (!prepared) {
    throw new Error('Sender publication requires prepared principals')
  }
  if ('error' in prepared) {
    throw prepared.error
  }
  params.gate.notePrincipalsCommitted(params.db)
  return {
    principals: prepared.values,
    principalsRead: params.principalsGeneration,
    pairing: params.pairing
  }
}

export function readAgentSenderTerminals(params: {
  db: OrchestrationDb | null
  principalsGeneration: string
  principalsRead: string
  pairing: number
  cachedPairing: number
  preparedPrincipals: { values: AgentSenderPrincipal[] } | { error: unknown } | undefined
  panes: Map<string, AgentSenderPane & { original: boolean }>
  gate: AgentSenderRefreshGate
  workerHistory: AgentSenderWorkerHistory
  work: AgentSenderHistoryWork
  preparedWorkers?: { workers: AgentSenderWorkers; error?: unknown }
  onHistoryRead: () => void
}): {
  terminal: Pick<AgentSenderScope, 'associations' | 'attachments'>
  nextPrincipals: {
    principals: AgentSenderPrincipal[]
    principalsRead: string
    pairing: number
  } | null
} {
  let read: AgentSenderWorkers = { workers: [], remote: [] }
  let nextPrincipals: {
    principals: AgentSenderPrincipal[]
    principalsRead: string
    pairing: number
  } | null = null
  if (params.db) {
    if (params.preparedWorkers) {
      if (params.preparedWorkers.error !== undefined) {
        throw params.preparedWorkers.error
      }
      read = params.preparedWorkers.workers
    } else {
      params.onHistoryRead()
      read = params.workerHistory.read(params.db, [...params.panes.values()], params.work)
    }
    nextPrincipals = applyPreparedPrincipals({
      db: params.db,
      principalsGeneration: params.principalsGeneration,
      principalsRead: params.principalsRead,
      pairing: params.pairing,
      cachedPairing: params.cachedPairing,
      preparedPrincipals: params.preparedPrincipals,
      gate: params.gate
    })
  }
  return {
    terminal: buildTerminalSenderScope(params.panes, read),
    nextPrincipals
  }
}

export function refreshChatSenders(params: {
  checked: ReturnType<AgentSenderRefreshGate['check']>
  chatKey: unknown[]
  chats: AgentSenderAssociation[]
  gate: AgentSenderRefreshGate
  work: { chatRecords: number }
  onChatRead: () => void
}): { changed: boolean; chatKey: unknown[]; chats: AgentSenderAssociation[] } {
  if (params.checked.chatFastHit) {
    return { changed: false, chatKey: params.chatKey, chats: params.chats }
  }
  const chatKey = buildChatSenderKey(
    params.checked.chatListRecords,
    params.checked.chatIdentityRevision,
    params.checked.records
  )
  const changed = !same(chatKey, params.chatKey)
  let chats = params.chats
  if (changed) {
    params.onChatRead()
    chats = readAgentSenderSessions(params.checked.records, params.work)
  }
  params.gate.recordChat(params.checked.chatListRecords, params.checked.chatIdentityRevision)
  return { changed, chatKey: changed ? chatKey : params.chatKey, chats }
}

export function withdrawUnprovedWorkers(
  terminal: Pick<AgentSenderScope, 'associations' | 'attachments'>,
  publisher: AgentSenderPublisher,
  error: unknown
): Pick<AgentSenderScope, 'associations' | 'attachments'> {
  const next = { ...terminal, associations: stripDispatchActorRows(terminal.associations) }
  const current = publisher.current()
  if (current.associations.some((row) => row.dispatchActor === true)) {
    publisher.publish({
      ...current,
      associations: stripDispatchActorRows(current.associations),
      attachments: [...current.attachments]
    })
  }
  console.warn('[runtime] Sender identity publication failed', error)
  return next
}
