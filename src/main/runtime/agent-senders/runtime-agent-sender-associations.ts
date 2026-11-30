import { AgentSenderHandleIncarnations } from './agent-sender-handle-incarnations'
import type { Dependencies } from './runtime-agent-sender-dependencies'
export {
  type AgentSenderHandleReads,
  type TerminalHandleAccess
} from './runtime-agent-sender-dependencies'
import type {
  AgentSenderAssociation,
  AgentSenderPublication,
  AgentSenderRevision
} from '../../../shared/orchestration/mailbox/agent-sender-associations'
import { readLiveAgentSenderPanes, type AgentSenderPane } from './agent-sender-live-panes'
import {
  withPreparedAgentSenderPrincipals,
  type AgentSenderPrincipal
} from './agent-sender-principals'
import { readAgentSenderSessions } from './agent-sender-chat-sessions'
import { AgentSenderRefreshGate, type PreparedGenerationRead } from './agent-sender-refresh-gate'
import {
  buildChatSenderKey,
  buildTerminalSenderKey,
  buildTerminalSenderScope,
  stripDispatchActorRows
} from './agent-sender-terminal-scope'
import {
  AgentSenderWorkerHistory,
  type AgentSenderWorkers
} from './runtime-agent-sender-worker-history'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  AgentSenderPublisher,
  sameAgentSenderKey as same,
  type AgentSenderScope
} from './runtime-agent-sender-publication'

/** Publishes where each sender a card saves runs now: the terminal its handle names, the worker
 *  lineage a Dispatch continued into, and chats by session. Terminal and chat inputs rebuild
 *  separately, only when the facts they read change; status ticks and leases rebuild nothing. */
export class RuntimeAgentSenderAssociations {
  private database: OrchestrationDb | null = null
  /** Kept per database connection, whose triggers mark what each write can change. */
  private workerHistory = new AgentSenderWorkerHistory()
  private principalsRead = ''
  private pairing = -1
  private principals: AgentSenderPrincipal[] = []
  private historyReads = 0
  private chatReads = 0
  private generationReads = 0
  private readonly work = {
    lineageReads: 0,
    paneReads: 0,
    chatRecords: 0,
    leafVisits: 0,
    ptyVisits: 0
  }
  workForTest() {
    return {
      historyReads: this.historyReads,
      chatReads: this.chatReads,
      generationReads: this.generationReads,
      ...this.work
    }
  }
  /** The process each handle was first seen running; a respawn that kept the handle is not it. */
  private readonly handleIncarnations = new AgentSenderHandleIncarnations()
  private readonly gate = new AgentSenderRefreshGate()
  private terminalKey: unknown[] = []
  private failedKey: unknown[] = []
  private terminal: Pick<AgentSenderScope, 'associations' | 'attachments'> = {
    associations: [],
    attachments: []
  }
  private chatKey: unknown[] = []
  private chats: AgentSenderAssociation[] = []
  readonly publisher = new AgentSenderPublisher((id) => this.deps.hasPublishedScope?.(id) ?? false)
  constructor(private readonly deps: Dependencies) {}

  private publicationTail: Promise<void> = Promise.resolve()
  private preparedPrincipals: { values: AgentSenderPrincipal[] } | { error: unknown } | undefined
  private preparedTerminalSnapshot:
    | {
        readonly db: OrchestrationDb | null
        readonly checked: ReturnType<AgentSenderRefreshGate['check']>
        readonly terminalFastHit: true
      }
    | {
        readonly db: OrchestrationDb | null
        readonly checked: ReturnType<AgentSenderRefreshGate['check']>
        readonly terminalFastHit: false
        readonly preparedGeneration: PreparedGenerationRead
        readonly panes: Map<string, AgentSenderPane & { original: boolean }>
        readonly terminalKey: unknown[]
        readonly terminalChanged: boolean
        readonly workers: AgentSenderWorkers
        readonly workersError?: unknown
      }
    | undefined
  private readyRefreshScheduled = false

  /** Coalesces DB-ready refreshes into one prepared publication so `build()` never runs unprepared. */
  scheduleDatabaseReadyRefresh(): Promise<void> {
    if (this.readyRefreshScheduled) {
      return this.publicationTail
    }
    this.readyRefreshScheduled = true
    return this.withPreparedPublication(() => {
      this.readyRefreshScheduled = false
      this.build()
    })
  }

  /** Preparation may yield; the consumer owns a complete synchronous publication and delivery. */
  withPreparedPublication<T>(
    consume: () => T extends PromiseLike<unknown> ? never : T,
    prepare = true
  ): Promise<T> {
    const result = this.publicationTail.then((): T | Promise<T> => {
      if (prepare) {
        const db = this.deps.getDb()
        if (
          this.gate.canReusePrincipals(
            db,
            this.database,
            this.deps.pairingGeneration(),
            this.pairing
          )
        ) {
          this.preparedPrincipals = { values: db ? this.principals : [] }
          this.preparedTerminalSnapshot = this.prepareTerminalSnapshot(db)
        } else {
          return this.prepareAndConsume(consume)
        }
      }
      try {
        return consume()
      } finally {
        this.preparedPrincipals = undefined
        this.preparedTerminalSnapshot = undefined
      }
    })
    this.publicationTail = result.then(
      () => {},
      () => {}
    )
    return result
  }

  private prepareAndConsume<T>(
    consume: () => T extends PromiseLike<unknown> ? never : T
  ): Promise<T> {
    const cached = {
      db: this.database,
      generation: this.principalsRead,
      pairing: this.pairing,
      values: this.principals
    }
    return withPreparedAgentSenderPrincipals(this.deps, cached, (prepared) => {
      this.preparedPrincipals = prepared
      this.preparedTerminalSnapshot = this.prepareTerminalSnapshot(this.deps.getDb())
      try {
        return consume()
      } finally {
        this.preparedPrincipals = undefined
        this.preparedTerminalSnapshot = undefined
      }
    })
  }

  private prepareTerminalSnapshot(db: OrchestrationDb | null) {
    const install = db !== this.database
    if (install) {
      this.database = db
      this.workerHistory = new AgentSenderWorkerHistory()
      this.principalsRead = ''
      this.principals = []
      this.gate.resetForDatabaseChange()
    }
    const checked = this.gate.check(this.deps, db, install, this.failedKey.length > 0)
    if (checked.terminalFastHit) {
      return {
        db,
        checked,
        terminalFastHit: true as const
      }
    }
    const preparedGeneration = this.gate.prepareGeneration(
      db,
      install,
      checked.dbTriggersUnchanged,
      () => {
        this.generationReads++
      }
    )
    const panes = this.livePanes()
    const terminalKey = buildTerminalSenderKey(
      preparedGeneration.generation?.history,
      preparedGeneration.generation?.principals,
      checked.pairing,
      checked.peerFingerprint,
      panes
    )
    const terminalChanged =
      !same(terminalKey, this.terminalKey) && !same(terminalKey, this.failedKey)
    let workers: AgentSenderWorkers = { workers: [], remote: [] }
    let workersError: unknown
    if (terminalChanged && db) {
      try {
        this.historyReads++
        workers = this.workerHistory.read(db, [...panes.values()], this.work)
      } catch (error) {
        workersError = error
      }
    }
    return {
      db,
      checked,
      terminalFastHit: false as const,
      preparedGeneration,
      panes,
      terminalKey,
      terminalChanged,
      workers,
      ...(workersError !== undefined ? { workersError } : {})
    }
  }

  /** Display bookkeeping: a failure preserves ordinary rows but withdraws unproved workers. */
  build(worktreeId?: string): AgentSenderPublication {
    try {
      this.refresh()
    } catch (error) {
      this.terminal = {
        ...this.terminal,
        associations: stripDispatchActorRows(this.terminal.associations)
      }
      const current = this.publisher.current()
      if (current.associations.some((row) => row.dispatchActor === true)) {
        // Unread custody cannot prove any worker, including historical aliases; a relevant change retries.
        this.publisher.publish({
          ...current,
          associations: stripDispatchActorRows(current.associations),
          attachments: [...current.attachments]
        })
      }
      console.warn('[runtime] Sender identity publication failed', error)
    }
    return worktreeId ? this.publisher.scope(worktreeId) : this.publisher.current()
  }

  /** A window graph reply carries the rows only when the window's applied base is stale. */
  buildForGraph(base: AgentSenderRevision | undefined) {
    this.build()
    return this.publisher.forGraph(base)
  }
  /** The scope a client frame carries; remembered so a refresh republishes only changed worktrees. */
  buildForFrame = (worktreeId: string): AgentSenderPublication =>
    this.buildForFramePass()(worktreeId)
  /** One refresh for a synchronous pass that frames many worktrees: each reads that one result. */
  buildForFramePass(): (worktreeId: string) => AgentSenderPublication {
    this.build()
    return (worktreeId) => this.publisher.frame(worktreeId)
  }

  acknowledgeFrame = (worktreeId: string, scope: AgentSenderPublication): void =>
    this.publisher.acknowledgeFrame(worktreeId, scope)
  retireScope = (worktreeId: string): void => this.publisher.retireScope(worktreeId)
  releaseDerivedHistory(): void {
    try {
      this.workerHistory.release(this.database)
    } catch (error) {
      console.warn('[runtime] Sender identity history cleanup failed', error)
    } finally {
      this.terminalKey = []
      this.failedKey = []
      this.gate.invalidateTerminal()
    }
  }
  scopeCountsForTest = () => this.publisher.scopeCountsForTest()
  /** Worktrees whose scope differs from the one their last frame carried; an unframed one has no stale client. */
  changedScopes(worktreeIds: Iterable<string>): string[] {
    this.build()
    return this.publisher.changedScopes(worktreeIds)
  }

  private livePanes() {
    return readLiveAgentSenderPanes(this.deps, this.work, (handle, incarnation) =>
      this.handleIncarnations.matches(handle, incarnation)
    )
  }

  private publishCurrent(db: OrchestrationDb | null, peerFingerprint: string | undefined): void {
    this.publisher.publish({
      associations: [...this.terminal.associations, ...this.chats],
      principals: db ? this.principals : [],
      attachments: this.terminal.attachments,
      ...(peerFingerprint ? { peerFingerprint } : {})
    })
  }

  /** A handle names the execution it was issued to; restart reattach keeps both, but a respawn
   *  that kept the handle runs a fresh shell, so its old cards no longer name what runs there. */
  private refresh(): void {
    const db = this.deps.getDb()
    const snapshot =
      this.preparedTerminalSnapshot && this.preparedTerminalSnapshot.db === db
        ? this.preparedTerminalSnapshot
        : undefined
    // Consume the prepared snapshot once so a second build() in the same turn sees settled gate state.
    if (snapshot) {
      this.preparedTerminalSnapshot = undefined
    }
    const install = !snapshot && db !== this.database
    if (install) {
      this.database = db
      this.workerHistory = new AgentSenderWorkerHistory()
      this.principalsRead = ''
      this.principals = []
      this.gate.resetForDatabaseChange()
    }
    const checked =
      snapshot?.checked ?? this.gate.check(this.deps, db, install, this.failedKey.length > 0)
    const { pairing, peerFingerprint, records } = checked
    if (checked.terminalFastHit && checked.chatFastHit) {
      return
    }
    let chatsChanged = false
    if (!checked.chatFastHit) {
      const chatKey = buildChatSenderKey(
        checked.chatListRecords,
        checked.chatIdentityRevision,
        records
      )
      chatsChanged = !same(chatKey, this.chatKey)
      if (chatsChanged) {
        this.chatReads++
        this.chats = readAgentSenderSessions(records, this.work)
        this.chatKey = chatKey
      }
      this.gate.recordChat(checked.chatListRecords, checked.chatIdentityRevision)
    }
    if (checked.terminalFastHit) {
      if (chatsChanged) {
        this.publishCurrent(db, peerFingerprint)
      }
      return
    }
    let generation: PreparedGenerationRead['generation']
    let panes: Map<string, AgentSenderPane & { original: boolean }>
    let terminalKey: unknown[]
    let terminalChanged: boolean
    let preparedWorkers: { workers: AgentSenderWorkers; error?: unknown } | undefined
    if (snapshot && !snapshot.terminalFastHit) {
      this.gate.commitGeneration(checked.inTransaction, snapshot.preparedGeneration)
      generation = snapshot.preparedGeneration.generation
      panes = snapshot.panes
      terminalKey = snapshot.terminalKey
      terminalChanged = snapshot.terminalChanged
      preparedWorkers = {
        workers: snapshot.workers,
        ...('workersError' in snapshot ? { error: snapshot.workersError } : {})
      }
    } else {
      generation = this.gate.readGeneration(
        db,
        install,
        checked.dbTriggersUnchanged,
        checked.inTransaction,
        () => {
          this.generationReads++
        }
      )
      panes = this.livePanes()
      terminalKey = buildTerminalSenderKey(
        generation?.history,
        generation?.principals,
        pairing,
        peerFingerprint,
        panes
      )
      terminalChanged = !same(terminalKey, this.terminalKey) && !same(terminalKey, this.failedKey)
    }
    try {
      if (terminalChanged) {
        this.readTerminals(db, generation?.principals ?? '', panes, terminalKey, preparedWorkers)
      } else if (
        db !== null &&
        generation?.principals === this.principalsRead &&
        pairing === this.pairing
      ) {
        this.gate.notePrincipalsUnchanged(db)
      }
      this.gate.recordTerminalSettled(checked.inTransaction, this.failedKey.length > 0, {
        db,
        pairing,
        peerFingerprint,
        terminalIdentityRevision: checked.terminalIdentityRevision,
        mainSurfacesRevision: checked.mainSurfacesRevision
      })
    } finally {
      // A failed terminal read still publishes the chats read with it, beside the last good
      // terminal rows; publishing unchanged rows moves no revision.
      if (terminalChanged || chatsChanged) {
        this.publishCurrent(db, peerFingerprint)
      }
    }
  }

  private readTerminals(
    db: OrchestrationDb | null,
    principalsGeneration: string,
    panes: Map<string, AgentSenderPane & { original: boolean }>,
    key: unknown[],
    preparedWorkers?: { workers: AgentSenderWorkers; error?: unknown }
  ): void {
    let read: AgentSenderWorkers = { workers: [], remote: [] }
    try {
      if (db) {
        if (preparedWorkers) {
          if ('error' in preparedWorkers && preparedWorkers.error !== undefined) {
            throw preparedWorkers.error
          }
          read = preparedWorkers.workers
        } else {
          this.historyReads++
          read = this.workerHistory.read(db, [...panes.values()], this.work)
        }
        // Federated Dispatches and pairings name principals; worker writes never reread them.
        const pairing = this.deps.pairingGeneration()
        if (principalsGeneration !== this.principalsRead || pairing !== this.pairing) {
          const prepared = this.preparedPrincipals
          if (!prepared) {
            throw new Error('Sender publication requires prepared principals')
          }
          if ('error' in prepared) {
            throw prepared.error
          }
          this.principals = prepared.values
          this.principalsRead = principalsGeneration
          this.pairing = pairing
          this.gate.notePrincipalsCommitted(db)
        } else {
          this.gate.notePrincipalsUnchanged(db)
        }
      }
    } catch (error) {
      // The next identity change retries.
      this.failedKey = key
      this.gate.invalidateAfterTerminalFailure()
      throw error
    }
    this.terminalKey = key
    this.failedKey = []
    this.terminal = buildTerminalSenderScope(panes, read)
  }
}
