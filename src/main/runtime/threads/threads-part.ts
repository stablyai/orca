import type { ThreadsChangeResult, ThreadsListResult } from '#shared/threads/thread-wire'
import type {
  ThreadsChangeRequest,
  ThreadsSyncRequest
} from '#shared/rpc-contract/threads/threads-params'
import type { ThreadsSyncResult } from '#shared/threads/thread-sync-wire'
import { syncWithDesktop } from './desktop-thread-reports'
import { closeThreadPane } from './close-thread-pane'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import { threadsAskedByWorker, workerQuestions } from './worker-questions'
import { ThreadChanges, type LocatedThread } from './thread-changes'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  choiceHolds,
  lastLook,
  findThreadRecord,
  threadKey,
  threadTurn,
  threadWorkspace,
  type ThreadChoice,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { rowConversationOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import {
  endThreadSnoozeOnNews,
  markThreadsSeen,
  setThreadNotificationSnooze,
  SNOOZE_NEWS_STANDS_MS,
  standingRequests,
  threadSnoozes
} from '../push/notifications/thread-notification-snoozes'
import { contentSnapshotId } from '../rpc/workspace-client-views/content-snapshot-id'
import { jsonWithoutCountdowns } from '../rpc/workspace-client-views/worktree-catalog-snapshot'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { RuntimeWorktreeAgentSource } from '../workspaces/process-listing/runtime-worktree-agent-source'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup
} from '../workspaces/process-listing/runtime-worktree-summary-paths'
import { closedThreads, closedThreadTitles, loosePath } from './closed-thread-list'
import { openThreadState, placedAt, runningPanes, withChatFacts } from './open-thread-states'
import { ThreadRecordStore } from './thread-record-store'
import { readThreadTabs, threadOfRow, type NamedRow, type ThreadTabs } from './thread-tabs'
import type { Threads, ThreadsDeps } from './threads-contract'

const MAX_TITLE_CHARS = 200

type LastRow = NamedRow &
  Pick<
    AgentStatusIpcPayload,
    | 'prompt'
    | 'personSentAt'
    | 'state'
    | 'stateStartedAt'
    | 'turnStartedAt'
    | 'commandOnly'
    | 'mainAgent'
  >

export class ThreadsPart implements Threads {
  private readonly store: ThreadRecordStore
  /** By pane: a tab takes its name with it when it closes, before its agent's row goes. */
  private readonly lastSeen = new Map<string, { title: string | null; worker: boolean }>()
  /** By pane: the key of its thread, whose saved look was taken while it was open there. */
  private readonly openLooks = new Map<string, string>()
  private readonly waiting = new Map<string, NodeJS.Timeout>()
  /** By pane: the questions and faults that have yet to stand, and since when. */
  private readonly news = new Map<string, ReadonlyMap<string, number>>()

  private readonly changes: ThreadChanges

  constructor(private readonly deps: ThreadsDeps) {
    this.store = new ThreadRecordStore(deps.host)
    this.changes = new ThreadChanges({
      store: this.store,
      locate: (id) => this.locate(id),
      close: (thread, options) => closeThreadPane(deps, thread, options),
      forgetResumes: (thread) => this.forgetResumes(thread),
      markRead: (pane) => this.markRead(pane),
      keepLook: (pane) => this.keepLook(pane),
      workerQuestions: (pane) =>
        workerQuestions(
          pane,
          deps.agents.paneAgentStatuses.list().map(withChatFacts),
          deps.bots.agentOrchestrationByPaneKey()
        )
    })
  }

  start(): void {
    const { agents, bots, events } = this.deps
    agents.agentTransitions.subscribeHostLists((change, row) => {
      // Restored agents are only seeded, and can close before they ever move.
      if (change.kind !== 'observed' && row) {
        this.noteSeen(row)
      }
    })
    this.store.onChanged(() => {
      const botIds = bots.agentListChangedBotIds(new Set())
      events.emitClientEvent({ type: 'agentListChanged', ...(botIds ? { botIds } : {}) })
      events.notifyThreadsChanged()
    })
  }

  openStates(
    ...[rowSources, orchestration, worktrees]: Parameters<Threads['openStates']>
  ): ReturnType<Threads['openStates']> {
    const now = Date.now()
    const running = runningPanes(rowSources.values(), orchestration, now)
    // A workspace a dispatch made is work of the thread that sent it, as on the desktop.
    const dispatched = new Set(
      worktrees.flatMap(({ id, orchestrationProvenance }) => (orchestrationProvenance ? [id] : []))
    )
    return (source: RuntimeWorktreeAgentSource) =>
      dispatched.has(source.worktreeId ?? '')
        ? undefined
        : openThreadState(this.store, source, {
            running: running.has(source.paneKey),
            newsYetToStand: this.news.has(source.paneKey),
            closedLook: (record) => this.closedLook(record, source.status),
            now
          })
  }

  placedAt(source: RuntimeWorktreeAgentSource): number {
    return placedAt(this.store, source, (record) => this.closedLook(record, source.status))
  }

  agentRowChanged(row: AgentStatusIpcPayload): void {
    const thread = threadOfRow(row)
    if (!this.deps.host.store || !thread) {
      return
    }
    this.changes.noteTurn(thread, threadTurn(row))
    this.store.keepOther(row.paneKey, thread, true)
    const saved = this.store.savedSnooze(thread)
    if (saved && saved.key !== row.paneKey) {
      // Resumed in a new pane, whose alerts it must hold and whose reads count for it.
      this.store.moveSnooze(saved.key, row.paneKey, thread)
      this.captureOpen(row)
    }
    if (saved && !('cleared' in saved.row) && !this.store.hasLook(thread)) {
      // Snoozed before its agent had reported its session.
      this.captureOpen(row)
    }
    this.store.saveSeen(thread, row)
    this.refreshLook(row)
    if (this.hasUnsettledNews(row)) {
      this.lookAgain(row.paneKey)
    }
  }

  /** Ends its own snooze, and that of a thread that started it, on news. Answers whether some has yet to stand. */
  private hasUnsettledNews(row: AgentStatusIpcPayload): boolean {
    const { store } = this.deps.host
    const asks = row.state === 'waiting' || row.state === 'blocked'
    if (!store || !(this.store.hasSnooze(row.paneKey) || (asks && this.store.hasSnoozes()))) {
      return false
    }
    const facts = withChatFacts(row)
    const known = this.news.get(row.paneKey)
    const seenAt = (ids: readonly string[]) =>
      Math.min(...ids.map((id) => known?.get(id) ?? Date.now()))
    const pending = new Set(endThreadSnoozeOnNews(store, facts, seenAt))
    const orchestration = asks ? this.orchestrationOf(row.paneKey) : undefined
    const rows = threadSnoozes(store)
    for (const { pane, revision, news } of threadsAskedByWorker(
      facts,
      orchestration,
      (lead) => rows?.[lead]
    )) {
      if (Date.now() - seenAt(news) < SNOOZE_NEWS_STANDS_MS) {
        news.forEach((id) => pending.add(id))
      } else {
        const change = { paneKey: pane, revision, snooze: null }
        setThreadNotificationSnooze(store, change, { returnedAt: Date.now() })
      }
    }
    if (pending.size === 0) {
      this.news.delete(row.paneKey)
      return false
    }
    this.news.set(row.paneKey, new Map([...pending].map((id) => [id, seenAt([id])])))
    return true
  }

  /** The whole map is costly to rebuild, so it is read only for a chat or a terminal known as a worker. */
  private orchestrationOf(pane: string) {
    const { agents, bots } = this.deps
    return chatPaneKeySessionId(pane) || agents.getAgentStatusOrchestrationContextForPaneKey(pane)
      ? bots.agentOrchestrationByPaneKey()
      : undefined
  }

  /** News ends a snooze only once it has stood as long as an alert would wait for it. */
  private lookAgain(pane: string): void {
    if (this.waiting.has(pane)) {
      return
    }
    const oldest = Math.min(...(this.news.get(pane)?.values() ?? []), Date.now())
    const timer = setTimeout(
      () => {
        this.waiting.delete(pane)
        const [row] = this.deps.agents.readAgentStatusOfPanes([pane])
        if (row) {
          this.agentRowChanged(row)
        }
        // A timer can fire a little before the clock says so.
      },
      oldest + SNOOZE_NEWS_STANDS_MS + 50 - Date.now()
    )
    timer.unref()
    this.waiting.set(pane, timer)
  }

  noteRead(paneKeys: readonly string[]): void {
    if (this.deps.host.store) {
      markThreadsSeen(this.deps.host.store, paneKeys)
    }
  }

  standingRequests(paneKey: string): readonly string[] | undefined {
    const [row] = this.deps.agents.readAgentStatusOfPanes([paneKey])
    return row && standingRequests(withChatFacts(row))
  }

  /** Saves how an open thread looks, for the list to show should its agent not outlive this server. */
  keepLook(paneKey: string): void {
    const [row] = this.deps.agents.readAgentStatusOfPanes([paneKey])
    const thread = row && threadOfRow(row)
    if (!thread) {
      return
    }
    this.captureOpen(row)
    if (
      !findThreadRecord(this.store.records(), thread) &&
      row.executionHost !== 'shared' &&
      (thread.chat || !this.chatOwnsTerminal(thread))
    ) {
      // A chat's looks are its own, but desktops learn of its snooze from its record.
      this.store.put(thread)
    }
  }

  /** A listed thread must not look as it did when it was last chosen for, some turns ago. */
  private refreshLook(row: AgentStatusIpcPayload): void {
    const thread = threadOfRow(row)
    if (this.openLooks.has(row.paneKey) && !this.hasOpenLook(thread, row)) {
      this.openLooks.delete(row.paneKey)
    }
    const record = thread && findThreadRecord(this.store.records(), thread)
    if (
      row.state === 'done' &&
      record?.last &&
      record.last.at !== row.stateStartedAt &&
      !this.closedLook(record, row)
    ) {
      this.captureOpen(row)
    }
  }

  private captureOpen(row: AgentStatusIpcPayload): void {
    const thread = threadOfRow(row)
    if (thread && !thread.chat && row.executionHost !== 'shared') {
      const closed = this.closedLook(findThreadRecord(this.store.records(), thread), row)
      this.noteSeen(row)
      this.capture(row, row.state !== 'done')
      if (!closed) {
        this.openLooks.set(row.paneKey, threadKey(thread))
      }
    }
  }

  /** How a reopened thread looked when it closed. What was saved of an agent that still runs is no such look. */
  private closedLook(record: ThreadRecord | undefined, row: LastRow): ThreadRecord['last'] {
    return this.hasOpenLook(record, row) ? undefined : lastLook(record, row)
  }

  private hasOpenLook(thread: ThreadIdentity | undefined, { paneKey }: LastRow): boolean {
    const key = this.openLooks.get(paneKey)
    return key !== undefined && !!thread && threadKey(thread) === key
  }

  /** Its row can outlive the tab, or go before this is told. */
  chatTabHidden(sessionId: string): void {
    const [row] = this.deps.agents.readAgentStatusOfPanes([chatPaneKey(sessionId)])
    const saved = row ? undefined : this.savedChat(sessionId)
    if (row) {
      this.captureChat(sessionId, row)
    } else if (
      saved &&
      isOwnerFiled(saved.workspace) &&
      !this.deps.bots.botOfWorkspace(saved.workspace) &&
      (findThreadRecord(this.store.records(), saved)?.last?.at ?? 0) < (saved.last?.at ?? 0)
    ) {
      this.store.put(saved)
    }
  }

  agentEnded({ payload, ...ended }: EnrichedAgentHookEventPayload): void {
    const row = { ...ended, ...payload }
    const chat = chatPaneKeySessionId(row.paneKey)
    if (chat) {
      this.captureChat(chat, row)
    } else if (row.executionHost !== 'shared') {
      this.capture(row)
    }
    this.openLooks.delete(row.paneKey)
    this.lastSeen.delete(row.paneKey)
    this.news.delete(row.paneKey)
  }

  async listClosed(revision?: string): Promise<ThreadsListResult> {
    const { host, catalog, mail } = this.deps
    const tabs = readThreadTabs(this.deps)
    const quiet = this.chatsWithoutRow().filter((chat) => !tabs.isShown(chat))
    const listed = new Set(quiet.map(threadKey))
    const closed = Object.values(this.store.records()).filter(
      (record) => !listed.has(threadKey(record))
    )
    const records = [...closed, ...quiet]
    if (!records.some(({ last }) => last)) {
      return { revision: 'none', ...(revision === 'none' ? { unchanged: true } : { threads: [] }) }
    }
    const named = new Set(records.map(({ workspace }) => loosePath(workspace)))
    const { worktrees, platformByRepoId } = catalog.visibleResolvedWorktreeSnapshot(
      await catalog.listResolvedWorktreeSnapshot(),
      true,
      true
    )
    const { buildRuntimeWorktreePsSummaries } =
      await import('../workspaces/process-listing/runtime-worktree-ps-summaries')
    const summaries = buildRuntimeWorktreePsSummaries({
      store: host.store,
      resolvedWorktrees: worktrees.filter((worktree) => !worktree.orchestrationProvenance),
      // A phone asks often, and most hosts have hundreds of workspaces.
      lists: (worktreeId) => named.has(loosePath(worktreeId)),
      platformByRepoId
    })
    const summaryOf = createRuntimeWorktreePsSummaryLookup(summaries, () =>
      buildRuntimeWorktreeSummaryPathIndex(summaries, platformByRepoId)
    )
    const now = Date.now()
    const threads = closedThreads(records, {
      now,
      summaryOf: (workspace) => summaryOf(workspace) ?? undefined,
      isOpen: (record) =>
        tabs.isShown(record) ||
        (tabs.panesOf(record).length > 0 && !this.store.isChosen(record)) ||
        this.stillRuns(record),
      titleOf: closedThreadTitles(mail.orchestrationSenderNames.agentRowNamer()),
      paneOf: (record) => this.asleepIn(tabs, record)[0],
      snoozeOf: (record) => this.store.snoozeState(record, undefined, now)
    })
    const next = contentSnapshotId(jsonWithoutCountdowns(threads))
    return next === revision ? { revision: next, unchanged: true } : { revision: next, threads }
  }

  dropDeletedChats(): void {
    this.changes.dropDeletedChats(getStructuredAgentSessionHost()?.deps.store.deletedChats)
  }

  dropAdoptedTerminals(): void {
    this.changes.dropAdoptedTerminals((record) => this.chatOwnsTerminal(record))
  }

  /** Whether a chat already continues this terminal conversation, so only the chat lists it. */
  private chatOwnsTerminal({ workspace, agent, provider }: Pick<ThreadRecord, 'workspace' | 'agent' | 'provider'>): boolean {
    const store = getStructuredAgentSessionHost()?.deps.store
    if (!provider || !store || typeof store.conversationsKeyedBy !== 'function') {
      return false
    }
    return rowConversationOwners(store)(agent, provider).some(
      (owner) => owner.workspaceId === workspace
    )
  }

  sync(request: ThreadsSyncRequest): ThreadsSyncResult {
    // Also clears the threads of chats that an older Orca deleted.
    this.dropDeletedChats()
    // And of terminal conversations a chat took over, whose terminal rows older Orcas kept.
    this.dropAdoptedTerminals()
    const result = syncWithDesktop(request, this.store, this.deps, (pane) => this.keepLook(pane))
    // A desktop can report its old terminal row in the same sync that brings the chat that took it over.
    this.dropAdoptedTerminals()
    return result
  }

  change(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    return this.changes.change(request)
  }

  /** Finds a thread by its id: an open one also by its pane, or by a workspace its tab has moved from. */
  private locate(id: string): LocatedThread | undefined {
    const { host, agents, bots } = this.deps
    const asleep = (host.store?.getWorkspaceSessionHostIds() ?? []).flatMap((hostId) =>
      Object.values(host.store?.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey ?? {})
    )
    const rows = agents.paneAgentStatuses.list(undefined, asleep)
    const orchestration = bots.agentOrchestrationByPaneKey()
    const named = threadWorkspace(id)
    for (const row of rows) {
      const thread = threadOfRow(row)
      const workspace = named ?? thread?.workspace
      if (
        !thread ||
        !workspace ||
        (threadKey({ ...thread, workspace }) !== id &&
          threadKey({ ...thread, workspace, provider: undefined }) !== id)
      ) {
        continue
      }
      if (
        orchestration?.[row.paneKey] ||
        !isOwnerFiled(thread.workspace) ||
        bots.botOfWorkspace(thread.workspace)
      ) {
        return undefined
      }
      const sources = rows.map((other) => ({
        ...other,
        restoredUnconfirmed: other.restoredUnconfirmed || undefined,
        updatedAt: other.evidenceObservedAt ?? other.receivedAt
      }))
      const running = runningPanes(sources, orchestration, Date.now()).has(row.paneKey)
      return { thread, row: withChatFacts(row), running, hasTab: true }
    }
    const quiet = this.chatsWithoutRow().find((record) => threadKey(record) === id)
    const record = quiet ?? this.store.records()[id]
    if (!record?.last || bots.botOfWorkspace(record.workspace)) {
      return undefined
    }
    const { choice: _choice, last: _last, ...thread } = record
    const [pane] = this.asleepIn(readThreadTabs(this.deps), record)
    return {
      thread: { ...thread, pane: pane ?? thread.pane },
      running: false,
      hasTab: !!(quiet ?? pane)
    }
  }

  private markRead(pane: string): void {
    const patch = {
      acknowledgedAgentsByPaneKey: { [pane]: Date.now() },
      manuallyUnreadTurnsByPaneKey: { [pane]: null }
    }
    activityMarkRegistryForStore(this.deps.host.store)?.apply(patch)
    this.deps.events.agentList.noteFallback(patch)
  }

  /** A deleted thread must not come back once a tab that still holds it starts again. */
  private forgetResumes(thread: ThreadIdentity): void {
    for (const pane of readThreadTabs(this.deps).panesOf(thread)) {
      this.deps.host.inputs.retireUserClosedPaneResume?.(pane)
    }
  }

  /** The tabs that would resume it once opened, and show nothing until then. */
  private asleepIn(tabs: ThreadTabs, thread: ThreadIdentity): readonly string[] {
    const { records } = this.deps
    return tabs.panesOf(thread).filter((pane) => !records.hasLiveTerminalForPaneKey(pane))
  }

  /** A restart gives a slept chat no row, though its tab is still there. Reopening it shows that tab. */
  private chatsWithoutRow(): ThreadRecord[] {
    const chats = getStructuredAgentSessionHost()?.deps.store
    return (chats?.listVisibleSessionIds() ?? []).flatMap((sessionId) => {
      const thread = this.savedChat(sessionId)
      return thread ? [thread] : []
    })
  }

  /** A chat as its own saved record tells it, for one with no status. */
  private savedChat(sessionId: string): ThreadRecord | undefined {
    const chat = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    const pane = chatPaneKey(sessionId)
    if (!chat?.lastTurn || this.isWorker(pane)) {
      return undefined
    }
    const { at, prompt } = chat.lastTurn
    const { workspaceId: workspace } = chat.location
    const thread = { workspace, agent: chat.provider, chat: sessionId, pane }
    const { choice } = findThreadRecord(this.store.records(), thread) ?? {}
    if (choice?.state === 'deleted') {
      return undefined
    }
    return { ...thread, ...(choice ? { choice } : {}), last: { title: prompt ?? '', at } }
  }

  /** Its row can be gone from the lists while it still has its tab. */
  private stillRuns({ chat, pane, provider }: ThreadRecord): boolean {
    if (chat) {
      const chats = getStructuredAgentSessionHost()?.deps.store
      return !!chats && !chats.getConversation(chat)
    }
    const { agents, records } = this.deps
    const identity = agents.readPaneAgentIdentity(pane)
    return (
      !!identity &&
      !identity.ended &&
      // A Claude that moved to the background goes on as another session, which the pane only shows.
      (identity.status.providerSession?.id === provider || identity.executionHost === 'shared') &&
      records.hasLiveTerminalForPaneKey(pane)
    )
  }

  /** As worktree.ps nests its rows. */
  private isWorker(paneKey: string): boolean {
    return this.deps.bots.agentOrchestrationByPaneKey()?.[paneKey] !== undefined
  }

  private captureChat(sessionId: string, row: LastRow): void {
    const chat = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    if (chat && !this.isWorker(row.paneKey)) {
      this.noteSeen(row)
      this.capture(row)
    }
  }

  private capture(row: LastRow, midTurn = false): void {
    const turn = threadTurn(row)
    const seen = this.lastSeen.get(row.paneKey)
    const identity = threadOfRow(row)
    if (
      !identity ||
      !(identity.chat || identity.provider) ||
      seen?.worker ||
      !isOwnerFiled(identity.workspace) ||
      this.deps.bots.botOfWorkspace(identity.workspace) ||
      // A terminal conversation a chat took over lists as that chat alone.
      (!identity.chat && this.chatOwnsTerminal(identity))
    ) {
      return
    }
    const record = findThreadRecord(this.store.records(), identity)
    const prior = record?.choice
    const deleted = prior?.state === 'deleted'
    if (record && deleted && !this.cameBack(record, prior, row, turn)) {
      return
    }
    const unchanged = this.closedLook(record, row)
    const title = seen?.title || getAgentRowPrimaryText({ prompt: row.prompt })
    this.store.put({
      ...identity,
      ...(deleted ? { reopenedAt: Date.now() } : prior ? { choice: prior } : {}),
      last: unchanged ?? {
        title: (title || record?.last?.title || formatAgentTypeLabel(identity.agent)).slice(
          0,
          MAX_TITLE_CHARS
        ),
        at: row.stateStartedAt,
        ...(turn === undefined ? {} : { turn }),
        ...(midTurn ? { midTurn } : {})
      }
    })
  }

  /** The delete that closed a pane is told of its end late; only a thread opened again since is not deleted. */
  private cameBack(
    { chat, pane }: ThreadRecord,
    deleted: ThreadChoice,
    row: LastRow,
    turn: number | undefined
  ): boolean {
    return chat
      ? !choiceHolds(deleted, turn) || row.stateStartedAt > deleted.at
      : pane !== row.paneKey
  }

  private noteSeen(row: NamedRow): void {
    const { agents, mail, records } = this.deps
    const { paneKey } = row
    const title = mail.orchestrationSenderNames.agentRowNamer()({
      paneKey,
      tabId: parsePaneKey(paneKey)?.tabId,
      worktreeId: row.worktreeId,
      ptyId: records.getPtyRecordForPaneKey(paneKey)?.ptyId,
      agentType: row.agentType ?? null,
      providerSessionId: row.providerSession?.id
    })
    const worker = agents.getAgentStatusOrchestrationContextForPaneKey(paneKey) !== undefined
    this.lastSeen.set(paneKey, { title, worker })
  }
}
