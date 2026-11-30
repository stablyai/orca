import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { Dependencies } from './runtime-agent-sender-dependencies'
import {
  readAgentSenderGeneration,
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

/** Tracks O(1) trigger and identity revisions so unchanged sender refreshes skip SQLite and pane walks. */
export class AgentSenderRefreshGate {
  private lastGeneration: AgentSenderGeneration | null = null
  private lastHistoryTriggerBump = -1
  private lastPrincipalsTriggerBump = -1
  private principalsPreparedForDb: OrchestrationDb | null = null
  private principalsPreparedTriggerBump = -1
  private terminalFastKey: TerminalFastKey | null = null
  private chatFastKey: ChatFastKey | null = null

  resetForDatabaseChange(): void {
    this.lastGeneration = null
    this.lastHistoryTriggerBump = -1
    this.lastPrincipalsTriggerBump = -1
    this.principalsPreparedForDb = null
    this.principalsPreparedTriggerBump = -1
    this.terminalFastKey = null
  }

  invalidateTerminal(): void {
    this.terminalFastKey = null
  }

  invalidateAfterTerminalFailure(): void {
    this.terminalFastKey = null
    this.principalsPreparedForDb = null
    this.principalsPreparedTriggerBump = -1
  }

  canReusePrincipals(
    db: OrchestrationDb | null,
    activeDb: OrchestrationDb | null,
    pairing: number,
    cachedPairing: number
  ): boolean {
    if (db === null && activeDb === null) {
      return true
    }
    if (
      db === null ||
      db !== activeDb ||
      this.principalsPreparedForDb !== db ||
      db.db.isTransaction ||
      pairing !== cachedPairing
    ) {
      return false
    }
    const triggers = readAgentSenderTriggerRevisions(db)
    return triggers !== null && triggers.principals === this.principalsPreparedTriggerBump
  }

  check(deps: Dependencies, db: OrchestrationDb | null, install: boolean, hasFailure: boolean) {
    const pairing = deps.pairingGeneration()
    const peerFingerprint = deps.peerFingerprint()
    const terminalIdentityRevision = deps.terminalIdentityRevision?.()
    const mainSurfacesRevision = deps.mainSurfacesRevision?.()
    const records = deps.getSessionRecords()
    const inTransaction = db?.db.isTransaction ?? false
    const triggers = db && !install ? readAgentSenderTriggerRevisions(db) : null
    const dbTriggersUnchanged =
      !install &&
      !inTransaction &&
      (db === null ||
        (this.lastGeneration !== null &&
          triggers !== null &&
          triggers.history === this.lastHistoryTriggerBump &&
          triggers.principals === this.lastPrincipalsTriggerBump))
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
    const generation = readAgentSenderGeneration(db, install)
    if (!inTransaction) {
      const after = readAgentSenderTriggerRevisions(db)
      this.lastGeneration = generation
      this.lastHistoryTriggerBump = after?.history ?? -1
      this.lastPrincipalsTriggerBump = after?.principals ?? -1
    }
    return generation
  }

  notePrincipalsCommitted(db: OrchestrationDb): void {
    if (!db.db.isTransaction) {
      this.principalsPreparedForDb = db
      this.principalsPreparedTriggerBump = this.lastPrincipalsTriggerBump
    }
  }

  notePrincipalsUnchanged(db: OrchestrationDb): void {
    if (!db.db.isTransaction && this.principalsPreparedForDb === db) {
      this.principalsPreparedTriggerBump = this.lastPrincipalsTriggerBump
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
