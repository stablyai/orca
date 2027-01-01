import { AgentSessionConversationKeyIndexes } from './agent-session-conversation-key-index'
import { drainSerializedPromiseQueue } from '#shared/concurrency/keyed-serialized-operations'
import { AgentSessionRecordsChanged } from './agent-session-records-changed'
import { AgentSessionLeaseHolderIndex } from './agent-session-lease-holder-index'
import type { AgentSessionClearIndex } from './agent-session-record-lineage'
import type {
  AgentSessionStoreCommand,
  AgentSessionStoreCommandResult
} from './agent-session-store-command'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { JournalWriterEffectResult } from '../../../native-chat/agent-session-journal/journal-writer-effects'
import type {
  JournalOperationReceipt,
  JournalReceiptStage,
  JournalStagedReceipt
} from '../../../native-chat/agent-session-journal/writing/journal-row-writer'
import { assertJournalChatReadable } from '../../../native-chat/agent-session-journal/replay/journal-open-failure'
import type { AgentSessionStoreState } from './agent-session-store-state'
import type { CommandReceiptScope } from '../../../native-chat/agent-session-journal/writing/command-receipt-schema'
import { agentSessionRuntimeIncarnation } from './agent-session-runtime-attribution'
import {
  beginAgentSessionRuntimeRecord,
  readAgentSessionRuntimeEnds
} from './agent-session-runtime-end-record'
import {
  agentSessionReplacedRuntimes,
  type AgentSessionReplacedRuntime
} from '../ownership/agent-session-replaced-runtime'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/writing/journal-writer-store-row-changes'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'
import type {
  AgentSessionRecordCommand,
  AgentSessionRecordCommandResult
} from './agent-session-record-command'
import {
  adoptAgentSessionStoreCachePatch,
  applyReadOnlyRestartStoreCommand,
  prepareAgentSessionStoreCachePatch,
  agentSessionStoreCacheChanges,
  notifyAgentSessionStoreCacheChanges
} from './agent-session-store-cache'

export class AgentSessionStoreTransactions {
  private queue: Promise<unknown> = Promise.resolve()
  // Reads/reopens do not admit work; a count survives handle eviction without replaying history.
  private readonly admittedSends = new Map<string, number>()
  private readonly userNameVersions = new Map<string, number>()
  readonly acceptedSendListeners = new Set<(sessionId: string) => void>()
  readonly deathEvidenceListeners = new Set<(sessionId: string) => void>()
  readonly heldChangeListeners = new Set<() => void>()
  readonly recordsChanged = new AgentSessionRecordsChanged()
  private published: AgentSessionStoreState
  /** Moves only when a commit changes what chat sender identity reads. */
  senderIdentityRevision = 0
  /** Lineage survives admission and lease writes; membership and committed clear invalidate it. */
  private lineage: object = {}
  readonly keyIndexes = new AgentSessionConversationKeyIndexes()
  readonly leaseHolders: AgentSessionLeaseHolderIndex
  private readonly receiptCommits = new WeakMap<
    JournalReceiptStage,
    { remaining: number; results: (readonly JournalWriterEffectResult[])[]; failed: boolean }
  >()
  readonly replacedRuntimes: ReadonlyMap<string, AgentSessionReplacedRuntime>

  constructor(
    private readonly journalDatabase: JournalSqlDatabase,
    loaded: AgentSessionStoreState,
    hostId: string,
    readonly legacySessionTabIds: readonly string[],
    readonly clearIndex: AgentSessionClearIndex
  ) {
    this.published = {
      ...loaded,
      runtimeEnds: readAgentSessionRuntimeEnds(journalDatabase.stateDirectory)
    }
    this.leaseHolders = new AgentSessionLeaseHolderIndex(this.published)
    this.replacedRuntimes = agentSessionReplacedRuntimes(this.published, {
      hostId,
      incarnation: agentSessionRuntimeIncarnation()
    })
    // Before any owner this runtime records: a crash is concluded only from a recorded start.
    beginAgentSessionRuntimeRecord(
      journalDatabase.stateDirectory,
      agentSessionRuntimeIncarnation(),
      Date.now()
    )
  }

  get state(): AgentSessionStoreState {
    return this.published
  }

  lineageRevision(): object {
    return this.lineage
  }

  get readOnly(): boolean {
    return this.journalDatabase.readOnly
  }

  admittedSendCount = (sessionId: string): number => this.admittedSends.get(sessionId) ?? 0
  userNameVersion = (sessionId: string): number => this.userNameVersions.get(sessionId) ?? 0
  queueTail = (): Promise<unknown> => this.queue
  drain = (): Promise<void> => drainSerializedPromiseQueue(() => this.queue)

  readCommandReceipt(
    scope: CommandReceiptScope,
    operationId: string,
    options?: { signal?: AbortSignal }
  ) {
    return this.journalDatabase.readCommandReceipt(scope, operationId, options)
  }

  record<C extends AgentSessionRecordCommand>(
    sessionId: string,
    command: C,
    check?: () => void
  ): Promise<AgentSessionRecordCommandResult<C>> {
    return this.enqueue(async () => {
      check?.()
      if (
        command.kind === 'name-if-current' &&
        command.expectedUserNameVersion !== undefined &&
        this.userNameVersion(sessionId) !== command.expectedUserNameVersion
      ) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: name-if-current's result type includes null.
        return null as AgentSessionRecordCommandResult<C>
      }
      const result = await this.runMutation<AgentSessionRecordCommandResult<C>>({
        kind: 'record',
        sessionId,
        command
      })
      if (
        command.kind === 'user-name' &&
        command.write !== 'release' &&
        result !== null &&
        'applied' in result &&
        result.applied &&
        result.changed
      ) {
        this.userNameVersions.set(sessionId, this.userNameVersion(sessionId) + 1)
      }
      return result
    })
  }

  command<C extends AgentSessionStoreCommand>(
    command: C,
    check?: () => void
  ): Promise<AgentSessionStoreCommandResult<C>> {
    return this.enqueue(() => (check?.(), this.runMutation({ kind: 'command', command })))
  }

  commandIfNeeded<C extends AgentSessionStoreCommand>(
    build: () => C | null
  ): Promise<AgentSessionStoreCommandResult<C> | null> {
    return this.enqueue(async () => {
      const command = build()
      return command
        ? this.runMutation<AgentSessionStoreCommandResult<C>>({ kind: 'command', command })
        : null
    })
  }

  private runtimeStamp() {
    return { incarnation: agentSessionRuntimeIncarnation(), ends: this.published.runtimeEnds }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work)
    this.queue = run.catch(() => {})
    return run
  }

  private async runMutation<T>(input: AgentSessionStoreMutation): Promise<T> {
    if (this.readOnly && input.kind === 'command' && input.command.kind === 'restart') {
      const { next, result, writes } = applyReadOnlyRestartStoreCommand(
        this.published,
        input.command
      )
      this.publish(next, this.published, writes)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runMutation preserves the command/result correlation enforced by its typed public entry points.
      return result as T
    }
    assertJournalChatReadable(this.readOnly)
    const [result] = await this.journalDatabase.effects([
      { kind: 'store', mutation: { input, runtime: this.runtimeStamp() } }
    ])
    const [store] = this.publishResults([result])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store effect returns the result of this exact typed mutation.
    return store.value as T
  }

  mutationReceipt(
    mutation: AgentSessionStoreMutation | (() => AgentSessionStoreMutation),
    submissionSessionId?: string
  ): JournalOperationReceipt & Required<Pick<JournalOperationReceipt, 'stage'>> {
    return {
      stage: async (context): Promise<JournalStagedReceipt> => {
        assertJournalChatReadable(this.readOnly)
        const input = typeof mutation === 'function' ? mutation() : mutation
        const admitted = context.row === 'submission' ? submissionSessionId : undefined
        const effective =
          input.kind === 'operation' && !admitted ? { ...input, wakeSessionId: undefined } : input
        let group = this.receiptCommits.get(context)
        if (!group) {
          group = { remaining: 0, results: [], failed: false }
          this.receiptCommits.set(context, group)
        }
        const index = group.results.length
        group.results.push([])
        group.remaining++
        let adopted = false
        let settled = false
        const adopt: NonNullable<JournalStagedReceipt['adopt']> = (results) => {
          if (adopted) {
            return
          }
          adopted = true
          group.remaining--
          if (results === undefined) {
            group.failed = true
          } else if (results.length !== 1) {
            group.failed = true
            const error = new Error('the writer returned missing store results')
            this.journalDatabase.fault(error)
            throw error
          } else {
            group.results[index] = results
          }
          if (group.remaining === 0 && !group.failed) {
            try {
              this.publishResults(group.results.flat())
            } catch (error) {
              group.failed = true
              throw error
            }
          }
        }
        return {
          effects: [
            {
              kind: 'store',
              mutation: {
                input: effective,
                at: context.savedAt,
                runtime: this.runtimeStamp()
              }
            }
          ],
          adopt,
          settle: (results) => {
            if (settled) {
              return
            }
            settled = true
            adopt(results)
            if (results !== undefined && !group.failed && admitted) {
              this.admittedSends.set(admitted, this.admittedSendCount(admitted) + 1)
              this.acceptedSendListeners.forEach((listener) => listener(admitted))
            }
          }
        }
      }
    }
  }

  private publishResults(results: readonly JournalWriterEffectResult[]) {
    try {
      const stores = results.map((result) => {
        if (
          !result ||
          typeof result !== 'object' ||
          !('kind' in result) ||
          result.kind !== 'store'
        ) {
          throw new Error('the writer returned a different store result')
        }
        return result
      })
      const patch = prepareAgentSessionStoreCachePatch(
        this.published,
        stores.map((result) => result.writes)
      )
      this.publish(patch.next, patch.before, patch.writes, () => {
        adoptAgentSessionStoreCachePatch(this.published, patch.next, patch.writes!)
      })
      return stores
    } catch (error) {
      this.journalDatabase.fault(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  /** Commit a receipt separately when its command made no journal write; it settles exactly once. */
  async commitReceipt(receipt: JournalOperationReceipt): Promise<void> {
    if (!receipt.stage) {
      throw new Error('a record store receipt requires worker staging')
    }
    const staged = await receipt.stage({ savedAt: Date.now() })
    let results: JournalWriterEffectResult[] | undefined
    try {
      results = staged.effects.length > 0 ? await this.journalDatabase.effects(staged.effects) : []
    } finally {
      staged.settle(results)
    }
  }

  private publish(
    draft: AgentSessionStoreState,
    published: AgentSessionStoreState,
    writes: AgentSessionStoreRowWrites | null,
    adopt?: () => void
  ): void {
    if (writes) {
      const heldBefore =
        this.published.records.size > 0 || this.published.unreadableRecords.size > 0
      const changes = agentSessionStoreCacheChanges(published, draft, writes)
      if (changes.senderIdentity) {
        this.senderIdentityRevision++
      }
      if (changes.lineage) {
        this.lineage = {}
        this.clearIndex.applyCommitted(published, draft, writes.records)
      }
      if (adopt) {
        adopt()
      } else {
        this.published = draft
      }
      this.leaseHolders.applyCommitted(this.published, writes.records)
      this.keyIndexes.applyCommitted(
        published,
        this.published,
        writes.records,
        published.unreadableRecords !== draft.unreadableRecords
      )
      notifyAgentSessionStoreCacheChanges(published, draft, writes)
      for (const id of changes.deaths) {
        this.deathEvidenceListeners.forEach((listener) => listener(id))
      }
      // Cleanup can delete the last chat, so held flips both ways.
      const heldNow = this.published.records.size > 0 || this.published.unreadableRecords.size > 0
      if (heldBefore !== heldNow) {
        this.heldChangeListeners.forEach((listener) => listener())
      }
      this.recordsChanged.notify(writes)
    }
  }
}
