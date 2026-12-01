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
import { readLiveAgentSenderPanes } from './agent-sender-live-panes'
import {
  withPreparedAgentSenderPrincipals,
  type AgentSenderPrincipal
} from './agent-sender-principals'
import { AgentSenderRefreshGate } from './agent-sender-refresh-gate'
import {
  prepareAgentSenderTerminalSnapshot,
  readAgentSenderTerminals,
  refreshChatSenders,
  resolveAgentSenderTerminalInputs,
  withdrawUnprovedWorkers,
  type PreparedAgentSenderTerminalSnapshot
} from './agent-sender-terminal-snapshot'
import { AgentSenderWorkerHistory } from './runtime-agent-sender-worker-history'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { AgentSenderPublisher, type AgentSenderScope } from './runtime-agent-sender-publication'

/** Publishes where each sender a card saves runs now: the terminal its handle names, the worker
 *  lineage a Dispatch continued into, and chats by session. Terminal and chat inputs rebuild
 *  separately, only when the facts they read change; status ticks and leases rebuild nothing. */
export class RuntimeAgentSenderAssociations {
  private database: OrchestrationDb | null = null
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
  private preparedTerminalSnapshot: PreparedAgentSenderTerminalSnapshot | undefined

  /** Preparation may yield; the consumer owns a complete synchronous publication and delivery. */
  withPreparedPublication<T>(
    consume: () => T extends PromiseLike<unknown> ? never : T,
    options: boolean | { prepare?: boolean; canConsume?: () => boolean } = true
  ): Promise<T> {
    const prepare = typeof options === 'boolean' ? options : (options.prepare ?? true)
    const canConsume = typeof options === 'boolean' ? undefined : options.canConsume
    const runConsume = (): T => {
      try {
        return consume()
      } finally {
        const unused =
          this.preparedTerminalSnapshot?.kind === 'prepared' &&
          this.preparedTerminalSnapshot.terminalChanged &&
          this.preparedTerminalSnapshot.db !== null
        this.preparedPrincipals = undefined
        this.preparedTerminalSnapshot = undefined
        if (unused) {
          this.releaseDerivedHistory()
        }
      }
    }
    const result = this.publicationTail.then((): T | Promise<T> => {
      if (!prepare || (canConsume && !canConsume())) {
        return runConsume()
      }
      const db = this.deps.getDb()
      const prepareFor = (targetDb: OrchestrationDb | null) =>
        prepareAgentSenderTerminalSnapshot({
          ...this.snapshotParams(targetDb),
          install: this.installDatabaseIfChanged(targetDb)
        })
      if (
        this.gate.canReusePrincipals(db, this.database, this.deps.pairingGeneration(), this.pairing)
      ) {
        this.preparedPrincipals = { values: db ? this.principals : [] }
        this.preparedTerminalSnapshot = prepareFor(db)
        return runConsume()
      }
      return withPreparedAgentSenderPrincipals(
        this.deps,
        {
          db: this.database,
          generation: this.principalsRead,
          pairing: this.pairing,
          values: this.principals
        },
        (prepared) => {
          if (canConsume && !canConsume()) {
            return runConsume()
          }
          this.preparedPrincipals = prepared
          this.preparedTerminalSnapshot = prepareFor(this.deps.getDb())
          return runConsume()
        }
      )
    })
    this.publicationTail = result.then(
      () => {},
      () => {}
    )
    return result
  }

  private snapshotParams(db: OrchestrationDb | null) {
    return {
      db,
      deps: this.deps,
      gate: this.gate,
      workerHistory: this.workerHistory,
      work: this.work,
      terminalKey: this.terminalKey,
      failedKey: this.failedKey,
      livePanes: () => this.livePanes(),
      onGenerationRead: () => {
        this.generationReads++
      },
      onHistoryRead: () => {
        this.historyReads++
      }
    }
  }

  private installDatabaseIfChanged(db: OrchestrationDb | null): boolean {
    if (db === this.database) {
      return false
    }
    this.database = db
    this.workerHistory = new AgentSenderWorkerHistory()
    this.principalsRead = ''
    this.principals = []
    this.gate.resetForDatabaseChange()
    return true
  }

  /** Display bookkeeping: a failure preserves ordinary rows but withdraws unproved workers. */
  build(worktreeId?: string): AgentSenderPublication {
    try {
      this.refresh()
    } catch (error) {
      this.terminal = withdrawUnprovedWorkers(this.terminal, this.publisher, error)
    }
    return worktreeId ? this.publisher.scope(worktreeId) : this.publisher.current()
  }

  buildForGraph(base: AgentSenderRevision | undefined) {
    this.build()
    return this.publisher.forGraph(base)
  }
  buildForFrame = (worktreeId: string): AgentSenderPublication =>
    this.buildForFramePass()(worktreeId)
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
      if (snapshot.kind === 'error') {
        throw snapshot.error
      }
    }
    const install = !snapshot && this.installDatabaseIfChanged(db)
    const checked =
      snapshot?.checked ?? this.gate.check(this.deps, db, install, this.failedKey.length > 0)
    const { pairing, peerFingerprint } = checked
    if (checked.terminalFastHit && checked.chatFastHit) {
      return
    }
    const chatState = refreshChatSenders({
      checked,
      chatKey: this.chatKey,
      chats: this.chats,
      gate: this.gate,
      work: this.work,
      onChatRead: () => {
        this.chatReads++
      }
    })
    this.chatKey = chatState.chatKey
    this.chats = chatState.chats
    const chatsChanged = chatState.changed
    if (checked.terminalFastHit) {
      if (chatsChanged) {
        this.publishCurrent(db, peerFingerprint)
      }
      return
    }
    const base = this.snapshotParams(db)
    const { generation, panes, terminalKey, terminalChanged, preparedWorkers } =
      resolveAgentSenderTerminalInputs({ ...base, snapshot, install, checked })
    try {
      if (terminalChanged) {
        try {
          const updated = readAgentSenderTerminals({
            ...base,
            principalsGeneration: generation?.principals ?? '',
            principalsRead: this.principalsRead,
            pairing: this.deps.pairingGeneration(),
            cachedPairing: this.pairing,
            preparedPrincipals: this.preparedPrincipals,
            panes,
            preparedWorkers
          })
          if (updated.nextPrincipals) {
            this.principals = updated.nextPrincipals.principals
            this.principalsRead = updated.nextPrincipals.principalsRead
            this.pairing = updated.nextPrincipals.pairing
          }
          this.terminalKey = terminalKey
          this.failedKey = []
          this.terminal = updated.terminal
        } catch (error) {
          this.failedKey = terminalKey
          this.gate.invalidateAfterTerminalFailure()
          throw error
        }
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
      if (terminalChanged || chatsChanged) {
        this.publishCurrent(db, peerFingerprint)
      }
    }
  }
}
