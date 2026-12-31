import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { AgentSenderPrincipal } from './agent-sender-principals'
import type { Dependencies } from './runtime-agent-sender-dependencies'
import {
  readAgentSenderExternalRevisions,
  readAgentSenderGenerationSnapshot,
  readAgentSenderPrincipalsExternalVersion,
  readAgentSenderTriggerRevisions,
  type AgentSenderGeneration
} from './runtime-agent-sender-history-triggers'

type TerminalFastKey = {
  db: OrchestrationDb | null
  pairing: number
  peerFingerprint: string | undefined
  terminalIdentityRevision: number
  mainSurfacesRevision: unknown
}

type ChatFastKey = {
  listRecords: unknown
  revision: number | null
}

/** Tracks trigger, logical external, and identity revisions so unchanged refreshes skip pane walks and generation rebuilds. */
export class AgentSenderRefreshGate {
  private lastGeneration: AgentSenderGeneration | null = null
  private lastHistoryTriggerBump = -1
  private lastPrincipalsTriggerBump = -1
  private lastExternalHistory: string | null = null
  private lastExternalPrincipals: string | null = null
  private principalsPreparedForDb: OrchestrationDb | null = null
  private principalsPreparedTriggerBump = -1
  private principalsPreparedExternalVersion: string | null = null
  private terminalFastKey: TerminalFastKey | null = null
  private chatFastKey: ChatFastKey | null = null

  resetForDatabaseChange(): void {
    this.lastGeneration = null
    this.lastHistoryTriggerBump = -1
    this.lastPrincipalsTriggerBump = -1
    this.lastExternalHistory = null
    this.lastExternalPrincipals = null
    this.principalsPreparedForDb = null
    this.principalsPreparedTriggerBump = -1
    this.principalsPreparedExternalVersion = null
    this.terminalFastKey = null
  }

  invalidateTerminal(): void {
    this.terminalFastKey = null
  }

  invalidateAfterTerminalFailure(): void {
    this.terminalFastKey = null
    this.principalsPreparedForDb = null
    this.principalsPreparedTriggerBump = -1
    this.principalsPreparedExternalVersion = null
  }

  /** Cached principals, only while proved current: a failed proof is no reuse, so preparation rereads. */
  reusablePrincipals(
    deps: Pick<Dependencies, 'getDb' | 'pairingGeneration'>,
    cached: { db: OrchestrationDb | null; pairing: number; values: AgentSenderPrincipal[] }
  ): { values: AgentSenderPrincipal[] } | undefined {
    try {
      const db = deps.getDb()
      if (db === null && cached.db === null) {
        return { values: [] }
      }
      if (
        db === null ||
        db !== cached.db ||
        this.principalsPreparedForDb !== db ||
        db.db.isTransaction ||
        deps.pairingGeneration() !== cached.pairing
      ) {
        return undefined
      }
      const triggers = readAgentSenderTriggerRevisions(db)
      return triggers !== null &&
        triggers.principals === this.principalsPreparedTriggerBump &&
        readAgentSenderPrincipalsExternalVersion(db) === this.principalsPreparedExternalVersion
        ? { values: cached.values }
        : undefined
    } catch {
      return undefined
    }
  }

  check(deps: Dependencies, db: OrchestrationDb | null, install: boolean, hasFailure: boolean) {
    const pairing = deps.pairingGeneration()
    const peerFingerprint = deps.peerFingerprint()
    const terminalIdentityRevision = deps.terminalIdentityRevision?.()
    const mainSurfacesRevision = deps.mainSurfacesRevision?.()
    const records = deps.getSessionRecords()
    const inTransaction = db?.db.isTransaction ?? false
    const triggers = db && !install ? readAgentSenderTriggerRevisions(db) : null
    const external =
      db &&
      !install &&
      !inTransaction &&
      this.lastGeneration !== null &&
      triggers !== null &&
      triggers.history === this.lastHistoryTriggerBump &&
      triggers.principals === this.lastPrincipalsTriggerBump
        ? readAgentSenderExternalRevisions(db)
        : null
    const dbTriggersUnchanged =
      !install &&
      !inTransaction &&
      (db === null ||
        (external !== null &&
          external.history === this.lastExternalHistory &&
          external.principals === this.lastExternalPrincipals))
    const terminalFastHit =
      dbTriggersUnchanged &&
      this.terminalFastKey !== null &&
      !hasFailure &&
      terminalIdentityRevision !== undefined &&
      this.terminalFastKey.db === db &&
      this.terminalFastKey.pairing === pairing &&
      this.terminalFastKey.peerFingerprint === peerFingerprint &&
      this.terminalFastKey.terminalIdentityRevision === terminalIdentityRevision &&
      this.terminalFastKey.mainSurfacesRevision === mainSurfacesRevision

    const chatListRecords = records?.listRecords
    const chatIdentityRevision =
      records === null ? null : (records.senderIdentityRevision?.() ?? undefined)
    const chatFastHit =
      this.chatFastKey !== null &&
      chatIdentityRevision !== undefined &&
      this.chatFastKey.listRecords === chatListRecords &&
      this.chatFastKey.revision === chatIdentityRevision

    return {
      pairing,
      peerFingerprint,
      terminalIdentityRevision,
      mainSurfacesRevision,
      records,
      inTransaction,
      dbTriggersUnchanged,
      terminalFastHit,
      chatFastHit,
      chatListRecords,
      chatIdentityRevision
    }
  }

  recordChat(listRecords: unknown, revision: number | null | undefined): void {
    this.chatFastKey = revision !== undefined ? { listRecords, revision } : null
  }

  readGeneration(
    db: OrchestrationDb | null,
    install: boolean,
    dbTriggersUnchanged: boolean,
    inTransaction: boolean,
    onSqlRead: () => void
  ): AgentSenderGeneration | null {
    if (!db) {
      return null
    }
    if (dbTriggersUnchanged && this.lastGeneration !== null) {
      return this.lastGeneration
    }
    onSqlRead()
    const snapshot = readAgentSenderGenerationSnapshot(db, install)
    if (!inTransaction) {
      const after = readAgentSenderTriggerRevisions(db)
      this.lastGeneration = snapshot.generation
      this.lastHistoryTriggerBump = after?.history ?? -1
      this.lastPrincipalsTriggerBump = after?.principals ?? -1
      this.lastExternalHistory = snapshot.externalHistory
      this.lastExternalPrincipals = snapshot.externalPrincipals
    }
    return snapshot.generation
  }

  notePrincipalsCommitted(db: OrchestrationDb): void {
    if (!db.db.isTransaction) {
      this.principalsPreparedForDb = db
      this.principalsPreparedTriggerBump = this.lastPrincipalsTriggerBump
      this.principalsPreparedExternalVersion = this.lastExternalPrincipals
    }
  }

  notePrincipalsUnchanged(db: OrchestrationDb): void {
    if (!db.db.isTransaction && this.principalsPreparedForDb === db) {
      this.principalsPreparedTriggerBump = this.lastPrincipalsTriggerBump
      this.principalsPreparedExternalVersion = this.lastExternalPrincipals
    }
  }

  recordTerminalSettled(
    inTransaction: boolean,
    hasFailure: boolean,
    key: Omit<TerminalFastKey, 'terminalIdentityRevision'> & {
      terminalIdentityRevision: number | undefined
    }
  ): void {
    this.terminalFastKey =
      !inTransaction && !hasFailure && key.terminalIdentityRevision !== undefined
        ? { ...key, terminalIdentityRevision: key.terminalIdentityRevision }
        : null
  }
}
