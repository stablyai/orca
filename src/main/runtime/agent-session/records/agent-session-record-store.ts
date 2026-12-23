import { recordHomeTitles, type TeammateHomeBots } from './agent-session-record-home-names'
import type * as usageLimitContinue from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { AgentSessionClearIndex } from './agent-session-record-lineage'
import type { createAgentSessionOwnerProof } from '../ownership/agent-session-owner-proof'
import { backfillAgentSessionPermissionModes } from '../ownership/agent-session-permission-backfill'
import { createAgentSessionConversationReceipts } from './agent-session-conversation-receipts'
import {
  agentSessionOperationKey,
  type AgentSessionOperationDecision,
  type AgentSessionOperationRow
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import {
  evaluateAgentSessionMutationOperation,
  type claimAgentSessionOperationInto,
  type admitAndClaimAgentSessionOperationInto,
  type settleAgentSessionOperationInto,
  type AgentSessionMutationOperationAdmission,
  type AgentSessionOperationAdmission
} from '../ownership/agent-session-operation-admission'
import { isAgentSessionClaimKeyVerifiable } from '../ownership/agent-session-claim-key-retention'
import type { AgentSessionOwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { readAgentSessionWorkspaceAttention } from './agent-session-workspace-attention'
import type { AgentSessionConversationKeys } from './agent-session-conversation-key-index'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AtRestAgentSessionOptionsReplacement } from './agent-session-record-options'
import type { AgentSessionProcessIdentityCommit } from '../ownership/agent-session-lease-transitions'
import type {
  AgentSessionFailedAcquisitionSettlement,
  AgentSessionFailedPostAcquisitionAttachmentSettlement
} from '../ownership/agent-session-acquisition-failure-settlement'
import type { AgentSessionLeaseRenewal } from '../ownership/agent-session-lease-renewal'
import {
  collectAgentSessionRestartProbes,
  type AgentSessionRestartProbeArgs
} from '../ownership/agent-session-restart-reconciliation'
import type { AgentSessionRecordCommand } from './agent-session-record-command'
import type { DeletedChat } from '../../../native-chat/chat-deletion/deleted-chats'
import { AgentSessionRecordForgets } from './agent-session-record-forgets'
import type {
  AgentSessionReserveRequest,
  AgentSessionReserveResult
} from '../ownership/agent-session-reservation-admission'
import {
  getAgentSessionConversation,
  selectWritableAgentSessionRecord,
  listAgentSessionConversations,
  listAgentSessionWorkspaceSessions,
  requireWritableAgentSessionRecord,
  heldAgentSessionIds,
  type LoadedAgentSessionStoreState,
  type AgentSessionStoreState
} from './agent-session-store-state'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { JournalOperationReceipt } from '../../../native-chat/agent-session-journal/writing/journal-row-writer'
import { agentSessionOperationOutcomeReceipt } from './agent-session-operation-receipt'
import type { JournalFirstSubmittedPrompt } from '../../../native-chat/agent-session-journal/journal-domain-first-submitted-prompt'
import { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import { createAgentSessionFoundingStore } from './agent-session-founding-store'
import type {
  CompareAndSetConversationName,
  SetAgentSessionStoreUserName
} from './agent-session-record-conversation-name'
import { JournalSqlConnectorReplies } from '../../../native-chat/agent-session-journal/connector-replies/journal-sql-connector-replies'

/** Single-writer records/operation ledger in the host chat-journal database. */

// Each renewal rewrites every live chat's record. Nothing reads the deadline (expiry never frees a
// lease), and the renewal time only bounds when a turn cut short by a crash ended.
export const AGENT_SESSION_LEASE_RENEW_INTERVAL_MS = 60_000,
  AGENT_SESSION_LEASE_TTL_MS = 3 * AGENT_SESSION_LEASE_RENEW_INTERVAL_MS

export class AgentSessionRecordStore extends AgentSessionRecordForgets {
  readonly conversationReceipts: ReturnType<typeof createAgentSessionConversationReceipts>

  private constructor(
    transactions: AgentSessionStoreTransactions,
    readonly hostId: string,
    journalDatabase: JournalSqlDatabase,
    deletedChats: readonly DeletedChat[],
    private readonly teammateHomeBots: TeammateHomeBots,
    loadedLocalFolderWorkspaceIds?: ReadonlySet<string>
  ) {
    super(transactions, journalDatabase, deletedChats, loadedLocalFolderWorkspaceIds)
    const founding = createAgentSessionFoundingStore(transactions)
    this.founding = {
      ...founding,
      prepare: (request) => {
        this.refuseDeletedSession(request.sessionId)
        return founding.prepare(request)
      }
    }
    this.conversationReceipts = createAgentSessionConversationReceipts(transactions)
  }

  /** Open chats with no tab (see `isSessionInBackground`): bot and worker chats. */
  listBackgroundSessionIds = (): string[] =>
    this.transactions.state.sessionTabs
      ?.backgroundSessionIds()
      .filter(this.isSessionInBackground) ?? []

  /** Structural readability does not depend on which agents this host can launch.
   *  `records` must come from this database's own load. */
  static open(args: {
    journalDatabase: JournalSqlDatabase
    records: LoadedAgentSessionStoreState
    hostId: string
    legacySessionTabIds: readonly string[]
    deletedChats?: readonly DeletedChat[]
    teammateHomeBots: TeammateHomeBots
  }): AgentSessionRecordStore {
    const { clearPredecessors, localFolderWorkspaceIds, ...records } = args.records
    const transactions = new AgentSessionStoreTransactions(
      args.journalDatabase,
      records,
      args.hostId,
      args.legacySessionTabIds,
      new AgentSessionClearIndex(clearPredecessors)
    )
    return new AgentSessionRecordStore(
      transactions,
      args.hostId,
      args.journalDatabase,
      args.deletedChats ?? [],
      args.teammateHomeBots,
      localFolderWorkspaceIds
    )
  }

  private get state(): AgentSessionStoreState {
    return this.transactions.state
  }

  /** Newer-build databases permit reads, never writes. */
  get readOnly(): boolean {
    return this.transactions.readOnly
  }

  backfillChatPermissionModes = (ranWithFullAccess: (provider: string) => boolean): Promise<void> =>
    backfillAgentSessionPermissionModes(this.transactions, ranWithFullAccess)

  // Reads hand out a teammate's Home titled (agent-session-record-home-names.ts); writes never see it.
  private readonly titles = recordHomeTitles(
    () => listAgentSessionConversations(this.state),
    () => this.transactions.lineageRevision(),
    () => this.teammateHomeBots()
  )
  getRecord = (sessionId: string): AgentSessionRecord | null =>
    this.titles.one(this.state.records.get(sessionId) ?? null)
  getConversation = (id: string) => this.titles.one(getAgentSessionConversation(this.state, id))
  listConversations = () => this.titles.all(listAgentSessionConversations(this.state))
  workspaceAttentionReads = (location: AgentSessionExecutionLocation) =>
    readAgentSessionWorkspaceAttention(this.journalDatabase, this.inScope(location), location)
  private inScope = (location: AgentSessionExecutionLocation) =>
    this.transactions.keyIndexes.inScope(this.state, location)
  /** The chats answering to `key` under `keys`, in listing order, without walking the history. */
  conversationsKeyedBy = (keys: AgentSessionConversationKeys, key: string) =>
    this.titles.all(this.transactions.keyIndexes.conversations(this.state, keys, key))
  /** Session ids answering to `key` under `keys`, directly from the index without projecting titles. */
  conversationIdsKeyedBy = (keys: AgentSessionConversationKeys, key: string): string[] =>
    this.transactions.keyIndexes.get(this.state, keys).sessionIds(key)
  senderIdentityRevision = (): number => this.transactions.senderIdentityRevision
  connectorReplies = () => new JournalSqlConnectorReplies(this.journalDatabase)
  /** Sessions a committed /clear continued into this one. */
  listClearedFrom = (sessionId: string): string[] => this.transactions.clearIndex.list(sessionId)
  /** The latest committed /clear predecessor of this session, without copying the bucket. */
  latestClearedFrom = (sessionId: string): string | null =>
    this.transactions.clearIndex.latest(sessionId)
  lineageRevision = (): object => this.transactions.lineageRevision()
  providerAliasOwner = (nativeId: string): string | null =>
    this.transactions.keyIndexes.providerAliasOwner(this.state, nativeId)
  selectWritableRecord = (sessionId: string) =>
    selectWritableAgentSessionRecord(this.state, sessionId)
  requireWritableRecord = (sessionId: string) =>
    requireWritableAgentSessionRecord(this.state, sessionId)

  listRecords = (): AgentSessionRecord[] => this.titles.all([...this.state.records.values()])

  /** Records whose lease may be held: what renewal and restart reconciliation visit. */
  hasUnreconciledLease = (): boolean => this.transactions.leaseHolders.hasUnreconciled()

  listLeaseHolders = (): AgentSessionRecord[] => this.transactions.leaseHolders.list(this.state)

  /** Replaced runtimes captured at load; absent for sessions this runtime created. */
  replacedRuntime = (sessionId: string) => this.transactions.replacedRuntimes.get(sessionId)

  /** Include unreadable records in presence queries. */
  listHeldSessionIds = (): string[] => heldAgentSessionIds(this.state)

  /** Includes unreadable rows; workspace cleanup can delete the last chat. */
  holdsRecords = (): boolean => this.state.records.size > 0 || this.state.unreadableRecords.size > 0

  /** One reader-pool point read: the earliest user message submitted at/after `sinceMs`. */
  async firstSubmittedUserPrompt(
    sessionId: string,
    sinceMs: number
  ): Promise<JournalFirstSubmittedPrompt> {
    const result = await this.journalDatabase.readers.point({
      sessionId,
      operation: { kind: 'first-submitted-prompt', sinceMs }
    })
    if (result.kind !== 'first-submitted-prompt') {
      throw new Error(`journal reader answered ${result.kind} for first-submitted-prompt`)
    }
    return result.first
  }

  /** Readable chats of exactly this workspace, and whether one this build cannot validate is also there. */
  listWorkspaceSessions = (location: AgentSessionExecutionLocation) =>
    listAgentSessionWorkspaceSessions(this.state, this.inScope(location), location)

  updateRecord = <C extends AgentSessionRecordCommand>(
    sessionId: string,
    command: C,
    check?: () => void
  ) => this.commitRecordCommand(sessionId, command, check)

  setConversationName = (sessionId: string, name: string | null) =>
    this.updateRecord(sessionId, { kind: 'name', name, now: Date.now() })

  setUserConversationName: SetAgentSessionStoreUserName = (sessionId, name, write, expectation) =>
    this.updateRecord(sessionId, { kind: 'user-name', name, write, now: Date.now(), expectation })

  // A teammate's Home keeps the title reads give it: never renamed.
  compareAndSetConversationName: CompareAndSetConversationName = (id, ...rest) =>
    this.titles.isHome(id) ? Promise.resolve(null) : this.nameIfCurrent(id, ...rest)

  private nameIfCurrent: CompareAndSetConversationName = (id, name, expected, contextId = null) =>
    this.updateRecord(id, { kind: 'name-if-current', name, expected, contextId, now: Date.now() })

  pinLaunchDirectory = (sessionId: string, launchDirectory: string): Promise<AgentSessionRecord> =>
    this.updateRecord(sessionId, { kind: 'launch-directory', launchDirectory, now: Date.now() })

  /** Unreadable records still count as present and can never grant writers. */
  isSessionUnreadable = (sessionId: string): boolean => this.state.unreadableRecords.has(sessionId)

  listOperationRows = (): AgentSessionOperationRow[] => [...this.state.operations.values()]

  getOperationRow = (callerKey: string, operationId: string): AgentSessionOperationRow | null =>
    this.state.operations.get(agentSessionOperationKey(callerKey, operationId)) ?? null

  isClaimKeyVerifiable = (keyId: string, now: number): boolean =>
    isAgentSessionClaimKeyVerifiable(this.state, keyId, now)

  reserveOwner = async (
    request: AgentSessionReserveRequest,
    check?: () => void
  ): Promise<AgentSessionReserveResult> => {
    this.refuseDeletedSession(request.sessionId)
    return this.commitStoreCommand(
      {
        kind: 'reserve',
        request: {
          ...request,
          spawnToken:
            typeof request.spawnToken === 'function' ? request.spawnToken() : request.spawnToken
        },
        leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS,
        legacyTabIds: this.transactions.legacySessionTabIds
      },
      check
    )
  }

  readonly founding: ReturnType<typeof createAgentSessionFoundingStore>

  commitProcessIdentity = (args: AgentSessionProcessIdentityCommit): Promise<AgentSessionRecord> =>
    this.updateRecord(args.sessionId, { kind: 'process', args })

  proveOwner = (args: Parameters<ReturnType<typeof createAgentSessionOwnerProof>>[0]) =>
    this.updateRecord(args.sessionId, {
      kind: 'prove',
      args,
      leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS
    })

  settleFailedAcquisition = (args: AgentSessionFailedAcquisitionSettlement) =>
    this.commitStoreCommand({ kind: 'failed-acquisition', args, attached: false })

  settleFailedPostAcquisitionAttachment = (
    args: AgentSessionFailedPostAcquisitionAttachmentSettlement
  ) => this.commitStoreCommand({ kind: 'failed-acquisition', args, attached: true })

  renewLease = (args: AgentSessionLeaseRenewal): Promise<AgentSessionRecord> =>
    this.renewLeases([args]).then(([renewed]) => renewed)

  renewLeases = (renewals: readonly AgentSessionLeaseRenewal[]): Promise<AgentSessionRecord[]> =>
    this.commitStoreCommand({ kind: 'renew', renewals, leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS })

  async evictProvenDeadOwner(args: {
    sessionId: string
    expectedFence: number
    probe: AgentSessionOwnerProbe
    now: number
  }): Promise<AgentSessionRecord> {
    return this.updateRecord(args.sessionId, { kind: 'evict', args })
  }

  cancelUsageLimitContinue = (id: string, cut: usageLimitContinue.UsageLimitContinueIdentity) =>
    this.updateRecord(id, { kind: 'cancel-continue', cut })

  clearUsageLimitContinueCancel = (
    id: string,
    cut: usageLimitContinue.UsageLimitContinueIdentity
  ) => this.updateRecord(id, { kind: 'clear-cancel-continue', cut })

  skipAsyncQuestions = (id: string, itemId: string) =>
    this.updateRecord(id, { kind: 'skip-async-questions', itemId })

  /** Reconcile loaded leases before writer admission. Newer databases keep verdicts in memory only and cannot grant writers. */
  async reconcileOnRestart(args: AgentSessionRestartProbeArgs) {
    const probes = await collectAgentSessionRestartProbes(this, args)
    return this.commitStoreCommand({ kind: 'restart', probes, now: args.now })
  }

  admitOperation = (args: AgentSessionOperationAdmission): Promise<AgentSessionOperationDecision> =>
    this.commitStoreCommand({ kind: 'admit', args })

  /** Global send ids survive caller reconnect/identity changes. */
  admitGlobalOperation = (
    args: AgentSessionOperationAdmission
  ): Promise<AgentSessionOperationDecision> =>
    this.commitStoreCommand({ kind: 'global-admit', args })

  admitMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    this.commitStoreCommand({ kind: 'admit-mutation', args })

  /** Replay evaluation writes nothing; admitMutationOperation owns the transaction. */
  evaluateMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    evaluateAgentSessionMutationOperation(this.state, args)

  /** Durable CAS decides which pending replay may run its effect; reading pending alone cannot grant it. */
  claimOperation = (args: Parameters<typeof claimAgentSessionOperationInto>[1]) =>
    this.commitStoreCommand({ kind: 'claim', args })

  admitAndClaimOperation = (args: Parameters<typeof admitAndClaimAgentSessionOperationInto>[1]) =>
    this.commitStoreCommand({ kind: 'admit-launch', args })

  recordOperationOutcome = (
    args: Parameters<typeof settleAgentSessionOperationInto>[1]
  ): Promise<void> =>
    this.transactions.commitReceipt(
      this.transactions.mutationReceipt({ kind: 'operation', operation: args })
    )

  /** Commit settlement with the journal write, including any action-owned record transformation;
   *  new submissions also clear Sleep in that draft. */
  operationOutcomeReceipt = (args: Parameters<typeof agentSessionOperationOutcomeReceipt>[1]) =>
    agentSessionOperationOutcomeReceipt(this.transactions, args)

  /** The journal commit revealing a stopped cut co-writes its withdrawal; a saved one needs none. */
  usageLimitContinueCancelReceipt = (
    id: string,
    cut: usageLimitContinue.UsageLimitContinueIdentity
  ): JournalOperationReceipt | undefined =>
    this.transactions.mutationReceipt({ kind: 'cancel-continue', sessionId: id, cut })

  /** Automatic queue admission uses the same record transition as a client's send receipt. */
  submissionReceipt = (sessionId: string) =>
    this.transactions.mutationReceipt({ kind: 'submission-wake', sessionId }, sessionId)

  onAcceptedSend = (listener: (sessionId: string) => void): (() => void) => {
    this.transactions.acceptedSendListeners.add(listener)
    return () => void this.transactions.acceptedSendListeners.delete(listener)
  }

  admittedSendCount = (sessionId: string) => this.transactions.admittedSendCount(sessionId)

  queueTail = (): Promise<unknown> => this.transactions.queueTail()

  drain = (): Promise<void> => this.transactions.drain()

  commitOperationReceipt = (receipt: JournalOperationReceipt) =>
    this.transactions.commitReceipt(receipt)

  readCommandReceipt = (...args: Parameters<AgentSessionStoreTransactions['readCommandReceipt']>) =>
    this.transactions.readCommandReceipt(...args)

  replaceSessionOptions = (args: AgentSessionOptionsReplacement): Promise<AgentSessionRecord> =>
    this.updateRecord(args.sessionId, { kind: 'options', args })

  replaceAtRestOptions = (replacements: readonly AtRestAgentSessionOptionsReplacement[]) =>
    this.commitStoreCommand({ kind: 'replace-options-batch', replacements })
}
