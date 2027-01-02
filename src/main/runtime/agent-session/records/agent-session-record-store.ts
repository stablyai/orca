import { readSavedMove, movedRecord, type ChatMoveCommand } from './agent-session-move'
import { recordHomeTitles, type TeammateHomeBots } from './agent-session-record-home-names'
import type * as usageLimitContinue from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { AgentSessionClearIndex } from './agent-session-record-lineage'
import { backfillAgentSessionPermissionModes } from '../ownership/agent-session-permission-backfill'
import { createAgentSessionConversationReceipts } from './agent-session-conversation-receipts'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { readAgentSessionWorkspaceAttention } from './agent-session-workspace-attention'
import type { AgentSessionConversationKeys } from './agent-session-conversation-key-index'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AtRestAgentSessionOptionsReplacement } from './agent-session-record-options'
import type { AgentSessionRecordCommand } from './agent-session-record-command'
import type { DeletedChat, DeletedChats } from '../../../native-chat/chat-deletion/deleted-chats'
import { AgentSessionFolderWorkspaces } from './agent-session-folder-workspaces'
import { AgentSessionJournalChatReads } from './agent-session-journal-chat-reads'
import { AgentSessionRecordForgets } from './agent-session-record-forgets'
import { AgentSessionRecordLeases } from './agent-session-record-leases'
import { AgentSessionRecordOperations } from './agent-session-record-operations'
import { AgentSessionRecordTabs } from './agent-session-record-tabs'
import {
  getAgentSessionConversation,
  selectWritableAgentSessionRecord,
  listAgentSessionConversations,
  listAgentSessionWorkspaceSessions,
  workspaceChatStatus,
  requireWritableAgentSessionRecord,
  heldAgentSessionIds,
  type LoadedAgentSessionStoreState,
  type AgentSessionStoreState
} from './agent-session-store-state'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { JournalOperationReceipt } from '../../../native-chat/agent-session-journal/writing/journal-row-writer'
import { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import { createAgentSessionFoundingStore } from './agent-session-founding-store'
import type {
  CompareAndSetConversationName,
  SetAgentSessionStoreUserName
} from './agent-session-record-conversation-name'
import { JournalSqlConnectorReplies } from '../../../native-chat/agent-session-journal/connector-replies/journal-sql-connector-replies'

type Tabs = AgentSessionRecordTabs
type Forgets = AgentSessionRecordForgets
type FolderWorkspaces = AgentSessionFolderWorkspaces
type ChatReads = AgentSessionJournalChatReads
type Leases = AgentSessionRecordLeases
type Operations = AgentSessionRecordOperations

function subscribe<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The host's chat records and operation ledger, with one writer: the chat-journal database. Reads, names and
 *  options are here; every other concern belongs to the part named for it. */
export class AgentSessionRecordStore {
  private readonly tabs: AgentSessionRecordTabs
  private readonly folderWorkspaces: AgentSessionFolderWorkspaces
  private readonly chatReads: AgentSessionJournalChatReads
  private readonly forgets: AgentSessionRecordForgets
  private readonly leases: AgentSessionRecordLeases
  private readonly operations: AgentSessionRecordOperations
  /** Deleted chats: their ids are never reused, their conversations never listed or adopted. */
  readonly deletedChats: DeletedChats
  readonly conversationReceipts: ReturnType<typeof createAgentSessionConversationReceipts>

  private constructor(
    private readonly transactions: AgentSessionStoreTransactions,
    readonly hostId: string,
    private readonly journalDatabase: JournalSqlDatabase,
    deletedChats: readonly DeletedChat[],
    private readonly teammateHomeBots: TeammateHomeBots,
    loadedLocalFolderWorkspaceIds?: ReadonlySet<string>
  ) {
    this.tabs = new AgentSessionRecordTabs(transactions)
    this.folderWorkspaces = new AgentSessionFolderWorkspaces(
      transactions,
      loadedLocalFolderWorkspaceIds
    )
    journalDatabase.conversions.lockedForMove = (id) =>
      !!this.state.unreadableRecords.get(id)?.conversation?.chatMove
    this.chatReads = new AgentSessionJournalChatReads(journalDatabase)
    this.forgets = new AgentSessionRecordForgets(
      transactions,
      journalDatabase,
      deletedChats,
      this.tabs
    )
    this.deletedChats = this.forgets.deletedChats
    this.leases = new AgentSessionRecordLeases(transactions, {
      getRecord: (id) => this.getRecord(id),
      refuseDeletedSession: (id) => this.forgets.refuseDeletedSession(id)
    })
    this.operations = new AgentSessionRecordOperations(transactions)
    const founding = createAgentSessionFoundingStore(transactions)
    this.founding = {
      ...founding,
      prepare: (request) => {
        this.forgets.refuseDeletedSession(request.sessionId)
        return founding.prepare(request)
      }
    }
    this.conversationReceipts = createAgentSessionConversationReceipts(transactions)
  }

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
  moveChat = (move: ChatMoveCommand) => this.transactions.command({ kind: 'chat-move', move })
  chatMove = (id: string) => readSavedMove(id, this.state.unreadableRecords.get(id)?.raw)?.move
  /** The copies here that still point at a chat which has moved on. */
  copiesOfMovedChat = (installationId: string, sessionId: string) =>
    [...this.state.unreadableRecords.keys()]
      .flatMap((id) => this.chatMove(id) ?? [])
      .filter(
        ({ targetInstallationId: to, targetSessionId, state }) =>
          state === 'moved' && to === installationId && targetSessionId === sessionId
      )
  /** The chats here that are locked for the move of their bot. */
  chatsLockedForBot = (botMove: string) =>
    [...this.state.unreadableRecords.keys()]
      .flatMap((id) => this.chatMove(id) ?? [])
      .filter((move) => move.state === 'locked' && move.botMove === botMove)
  workspaceChatStatus = (id: string, operation: 'sleep' | 'retain') =>
    workspaceChatStatus(this.state, id, operation)
  private movedChats = () =>
    [...this.state.unreadableRecords].flatMap(([id, row]) => movedRecord(id, row.raw) ?? [])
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

  listRecords = (scope?: 'deletion'): AgentSessionRecord[] => {
    const records = this.titles.all([...this.state.records.values()])
    return scope === 'deletion' && this.state.unreadableRecords.size
      ? records.concat(this.movedChats())
      : records
  }

  /** Include unreadable records in presence queries. */
  listHeldSessionIds = (): string[] => heldAgentSessionIds(this.state)

  /** Cancelling a pending transfer restores the original chat and its launch folder. */
  retainedLaunchDirectory = (id: string): string | undefined => {
    const { records, unreadableRecords } = this.state
    const record = records.get(id)
    if (record) {
      return record.launchDirectory
    }
    const saved = readSavedMove(id, unreadableRecords.get(id)?.raw)
    return saved?.move.state === 'locked' ? saved.restored.launchDirectory : undefined
  }

  /** Includes unreadable rows; workspace cleanup can delete the last chat. */
  holdsRecords = (): boolean => this.state.records.size > 0 || this.state.unreadableRecords.size > 0

  /** Readable chats of exactly this workspace, and whether one this build cannot validate is also there. */
  listWorkspaceSessions = (location: AgentSessionExecutionLocation) =>
    listAgentSessionWorkspaceSessions(this.state, this.inScope(location), location)

  updateRecord = <C extends AgentSessionRecordCommand>(
    sessionId: string,
    command: C,
    check?: () => void
  ) => this.transactions.record(sessionId, command, check)

  setConversationName = (sessionId: string, name: string | null) =>
    this.updateRecord(sessionId, { kind: 'name', name, now: Date.now() })

  setUserConversationName: SetAgentSessionStoreUserName = (sessionId, name, write, expectation) =>
    this.updateRecord(sessionId, { kind: 'user-name', name, write, now: Date.now(), expectation })

  userNameVersion = (sessionId: string): number => this.transactions.userNameVersion(sessionId)

  // A teammate's Home keeps the title reads give it: never renamed.
  compareAndSetConversationName: CompareAndSetConversationName = (id, ...rest) =>
    this.titles.isHome(id) ? Promise.resolve(null) : this.nameIfCurrent(id, ...rest)

  private nameIfCurrent: CompareAndSetConversationName = (
    id,
    name,
    expected,
    contextId = null,
    options
  ) =>
    this.updateRecord(id, {
      kind: 'name-if-current',
      name,
      expected,
      contextId,
      allowUserSource: options?.allowUserSource,
      expectedUserNameVersion: options?.expectedUserNameVersion,
      now: Date.now()
    })

  pinLaunchDirectory = (sessionId: string, launchDirectory: string): Promise<AgentSessionRecord> =>
    this.updateRecord(sessionId, { kind: 'launch-directory', launchDirectory, now: Date.now() })

  /** Unreadable records still count as present and can never grant writers. */
  isSessionUnreadable = (sessionId: string): boolean => this.state.unreadableRecords.has(sessionId)

  /** An unreadable chat in the current schema with no saved placement never ran under a daemon. */
  holdsUnreadablePlacement = (): boolean =>
    [...this.state.unreadableRecords.values()].some(
      ({ reason, raw }) =>
        reason === 'unsupported_schema' ||
        typeof raw !== 'object' ||
        raw === null ||
        Object.hasOwn(raw, 'lastRunPlacement')
    )

  readonly founding: ReturnType<typeof createAgentSessionFoundingStore>

  cancelUsageLimitContinue = (id: string, cut: usageLimitContinue.UsageLimitContinueIdentity) =>
    this.updateRecord(id, { kind: 'cancel-continue', cut })

  clearUsageLimitContinueCancel = (
    id: string,
    cut: usageLimitContinue.UsageLimitContinueIdentity
  ) => this.updateRecord(id, { kind: 'clear-cancel-continue', cut })

  skipAsyncQuestions = (id: string, itemId: string) =>
    this.updateRecord(id, { kind: 'skip-async-questions', itemId })

  /** The journal commit revealing a stopped cut co-writes its withdrawal; a saved one needs none. */
  usageLimitContinueCancelReceipt = (
    id: string,
    cut: usageLimitContinue.UsageLimitContinueIdentity
  ): JournalOperationReceipt | undefined =>
    this.transactions.mutationReceipt({ kind: 'cancel-continue', sessionId: id, cut })

  /** Automatic queue admission uses the same record transition as a client's send receipt. */
  submissionReceipt = (sessionId: string) =>
    this.transactions.mutationReceipt({ kind: 'submission-wake', sessionId }, sessionId)

  admittedSendCount = (sessionId: string) => this.transactions.admittedSendCount(sessionId)

  queueTail = (): Promise<unknown> => this.transactions.queueTail()

  drain = (): Promise<void> => this.transactions.drain()

  replaceSessionOptions = (args: AgentSessionOptionsReplacement): Promise<AgentSessionRecord> =>
    this.updateRecord(args.sessionId, { kind: 'options', args })

  replaceAtRestOptions = (replacements: readonly AtRestAgentSessionOptionsReplacement[]) =>
    this.transactions.command({ kind: 'replace-options-batch', replacements })

  /** Notify committed death evidence from every transition; listeners must not throw. */
  onDeathEvidence = (listener: (sessionId: string) => void): (() => void) =>
    subscribe(this.transactions.deathEvidenceListeners, listener)

  /** Notify when committed records start or stop holding any chat; listeners must not throw. */
  onHeldChange = (listener: () => void): (() => void) =>
    subscribe(this.transactions.heldChangeListeners, listener)

  /** Each commit's written or removed record ids, and whether it changed which chats have tabs, once
   *  the commit is published. */
  onRecordsChanged = (
    listener: (sessionIds: readonly string[], tabsChanged: boolean) => void
  ): (() => void) => subscribe(this.transactions.recordsChanged.listeners, listener)

  onAcceptedSend = (listener: (sessionId: string) => void): (() => void) =>
    subscribe(this.transactions.acceptedSendListeners, listener)

  /** How many conversations `listConversations` lists, without listing them. */
  conversationCount = (): number =>
    this.state.records.size +
    [...this.state.unreadableRecords.values()].filter((row) => row.conversation).length

  /** The record's frozen row: a commit that writes it replaces it, so identity says it changed. */
  recordStamp = (sessionId: string): object | undefined =>
    this.state.records.get(sessionId) ?? this.state.unreadableRecords.get(sessionId)

  // Which chats have tabs
  listVisibleSessionIds: Tabs['listVisibleSessionIds'] = (...args) =>
    this.tabs.listVisibleSessionIds(...args)
  isSessionTabVisible: Tabs['isSessionTabVisible'] = (...args) =>
    this.tabs.isSessionTabVisible(...args)
  isSessionTabRetired: Tabs['isSessionTabRetired'] = (...args) =>
    this.tabs.isSessionTabRetired(...args)
  initializeSessionTabs: Tabs['initializeSessionTabs'] = (...args) =>
    this.tabs.initializeSessionTabs(...args)
  getVisibleSessionTabIndex: Tabs['getVisibleSessionTabIndex'] = (...args) =>
    this.tabs.getVisibleSessionTabIndex(...args)
  getSessionTabId: Tabs['getSessionTabId'] = (...args) => this.tabs.getSessionTabId(...args)
  isSessionInBackground: Tabs['isSessionInBackground'] = (...args) =>
    this.tabs.isSessionInBackground(...args)
  isSessionExplicitlyClosed: Tabs['isSessionExplicitlyClosed'] = (...args) =>
    this.tabs.isSessionExplicitlyClosed(...args)
  listBackgroundSessionIds: Tabs['listBackgroundSessionIds'] = (...args) =>
    this.tabs.listBackgroundSessionIds(...args)
  backfillBackgroundSessions: Tabs['backfillBackgroundSessions'] = (...args) =>
    this.tabs.backfillBackgroundSessions(...args)
  setSessionTabVisibility: Tabs['setSessionTabVisibility'] = (...args) =>
    this.tabs.setSessionTabVisibility(...args)
  showSessionTabs: Tabs['showSessionTabs'] = (...args) => this.tabs.showSessionTabs(...args)
  hideSessionTabs: Tabs['hideSessionTabs'] = (...args) => this.tabs.hideSessionTabs(...args)

  // Deleting chats
  onChatCopied: Forgets['onChatCopied'] = (...args) => this.forgets.onChatCopied(...args)
  forgetIdleChat: Forgets['forgetIdleChat'] = (...args) => this.forgets.forgetIdleChat(...args)
  forgetChat: Forgets['forgetChat'] = (...args) => this.forgets.forgetChat(...args)
  noteCopies: Forgets['noteCopies'] = (...args) => this.forgets.noteCopies(...args)

  // Folder workspaces chats were saved under
  hasLoadedLocalFolderWorkspaces: FolderWorkspaces['hasLoadedLocalFolderWorkspaces'] = (...args) =>
    this.folderWorkspaces.hasLoadedLocalFolderWorkspaces(...args)
  hasLoadedLocalFolderWorkspace: FolderWorkspaces['hasLoadedLocalFolderWorkspace'] = (...args) =>
    this.folderWorkspaces.hasLoadedLocalFolderWorkspace(...args)
  rekeyWorkspaceLocations: FolderWorkspaces['rekeyWorkspaceLocations'] = (...args) =>
    this.folderWorkspaces.rekeyWorkspaceLocations(...args)

  // Answers read from the journal
  chatsHoldingMessage: ChatReads['chatsHoldingMessage'] = (...args) =>
    this.chatReads.chatsHoldingMessage(...args)
  cardsQueuedByAutomation: ChatReads['cardsQueuedByAutomation'] = (...args) =>
    this.chatReads.cardsQueuedByAutomation(...args)
  chatBytes: ChatReads['chatBytes'] = (...args) => this.chatReads.chatBytes(...args)
  firstSubmittedUserPrompt: ChatReads['firstSubmittedUserPrompt'] = (...args) =>
    this.chatReads.firstSubmittedUserPrompt(...args)

  // Leases
  hasUnreconciledLease: Leases['hasUnreconciledLease'] = (...args) =>
    this.leases.hasUnreconciledLease(...args)
  listLeaseHolders: Leases['listLeaseHolders'] = (...args) => this.leases.listLeaseHolders(...args)
  replacedRuntime: Leases['replacedRuntime'] = (...args) => this.leases.replacedRuntime(...args)
  reserveOwner: Leases['reserveOwner'] = (...args) => this.leases.reserveOwner(...args)
  commitProcessIdentity: Leases['commitProcessIdentity'] = (...args) =>
    this.leases.commitProcessIdentity(...args)
  proveOwner: Leases['proveOwner'] = (...args) => this.leases.proveOwner(...args)
  settleFailedAcquisition: Leases['settleFailedAcquisition'] = (...args) =>
    this.leases.settleFailedAcquisition(...args)
  settleFailedPostAcquisitionAttachment: Leases['settleFailedPostAcquisitionAttachment'] = (
    ...args
  ) => this.leases.settleFailedPostAcquisitionAttachment(...args)
  renewLease: Leases['renewLease'] = (...args) => this.leases.renewLease(...args)
  renewLeases: Leases['renewLeases'] = (...args) => this.leases.renewLeases(...args)
  evictProvenDeadOwner: Leases['evictProvenDeadOwner'] = (...args) =>
    this.leases.evictProvenDeadOwner(...args)
  reconcileOnRestart: Leases['reconcileOnRestart'] = (...args) =>
    this.leases.reconcileOnRestart(...args)

  // The operation ledger
  listOperationRows: Operations['listOperationRows'] = (...args) =>
    this.operations.listOperationRows(...args)
  getOperationRow: Operations['getOperationRow'] = (...args) =>
    this.operations.getOperationRow(...args)
  isClaimKeyVerifiable: Operations['isClaimKeyVerifiable'] = (...args) =>
    this.operations.isClaimKeyVerifiable(...args)
  admitOperation: Operations['admitOperation'] = (...args) =>
    this.operations.admitOperation(...args)
  admitGlobalOperation: Operations['admitGlobalOperation'] = (...args) =>
    this.operations.admitGlobalOperation(...args)
  admitMutationOperation: Operations['admitMutationOperation'] = (...args) =>
    this.operations.admitMutationOperation(...args)
  evaluateMutationOperation: Operations['evaluateMutationOperation'] = (...args) =>
    this.operations.evaluateMutationOperation(...args)
  claimOperation: Operations['claimOperation'] = (...args) =>
    this.operations.claimOperation(...args)
  admitAndClaimOperation: Operations['admitAndClaimOperation'] = (...args) =>
    this.operations.admitAndClaimOperation(...args)
  recordOperationOutcome: Operations['recordOperationOutcome'] = (...args) =>
    this.operations.recordOperationOutcome(...args)
  operationOutcomeReceipt: Operations['operationOutcomeReceipt'] = (...args) =>
    this.operations.operationOutcomeReceipt(...args)
  commitOperationReceipt: Operations['commitOperationReceipt'] = (...args) =>
    this.operations.commitOperationReceipt(...args)
  readCommandReceipt: Operations['readCommandReceipt'] = (...args) =>
    this.operations.readCommandReceipt(...args)
}
