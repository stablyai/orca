import {
  chatPaneAddressTabId,
  chatPaneKey,
  chatPaneKeySessionId
} from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  choiceHolds,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ThreadsChangeRequest } from '#shared/rpc-contract/threads/threads-params'
import type { ThreadsChangeResult, ThreadsListResult } from '#shared/threads/thread-wire'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isStructuredWorkerChat } from '../orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import {
  endThreadSnooze,
  endThreadSnoozeOnNews
} from '../push/notifications/thread-notification-snoozes'
import { contentSnapshotId } from '../rpc/workspace-client-views/content-snapshot-id'
import { withoutCountdowns } from '../rpc/workspace-client-views/worktree-catalog-snapshot'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { RuntimeWorktreeAgentSource } from '../workspaces/process-listing/runtime-worktree-agent-source'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import { closeThreadPane } from './close-thread-pane'
import { closedThreads } from './closed-thread-list'
import { openThreadIdentity, openThreadState, runningPanes } from './open-thread-states'
import { ThreadChanges, type LocatedThread } from './thread-changes'
import { ThreadRecordStore } from './thread-record-store'
import type { Threads, ThreadsDeps } from './threads-contract'
import { threadsAskedByWorker, workerQuestions } from './worker-questions'

const MAX_TITLE_CHARS = 200

type NamedRow = Pick<
  AgentStatusIpcPayload,
  'paneKey' | 'worktreeId' | 'agentType' | 'providerSession'
>

export class ThreadsPart implements Threads {
  private readonly store: ThreadRecordStore
  /** By pane: a tab takes its name with it when it closes, before its agent's row goes. */
  private readonly lastSeen = new Map<string, { title: string | null; worker: boolean }>()

  private readonly changes: ThreadChanges

  constructor(private readonly deps: ThreadsDeps) {
    this.store = new ThreadRecordStore(deps.host)
    this.changes = new ThreadChanges({
      store: this.store,
      locate: (id) => this.locate(id),
      close: (thread, options) => closeThreadPane(deps, thread, options),
      markRead: (pane) => this.markRead(pane),
      workerQuestions: (pane) =>
        workerQuestions(pane, this.openRows(), deps.bots.agentOrchestrationByPaneKey())
    })
  }

  start(): void {
    const { agents, bots, events } = this.deps
    agents.agentTransitions.subscribeHostLists((change, row) => {
      if (change.kind === 'moved' && row) {
        this.noteSeen(row)
      }
    })
    this.store.onChanged(() => {
      const botIds = bots.agentListChangedBotIds(new Set())
      events.emitClientEvent({ type: 'agentListChanged', ...(botIds ? { botIds } : {}) })
    })
  }

  openStates(
    ...[rowSources, orchestration]: Parameters<Threads['openStates']>
  ): ReturnType<Threads['openStates']> {
    const now = Date.now()
    const running = runningPanes(rowSources.values(), orchestration, now)
    return (source: RuntimeWorktreeAgentSource) =>
      openThreadState(this.store, source, running.has(source.paneKey), now)
  }

  agentRowChanged(row: AgentStatusIpcPayload): void {
    const { host, bots } = this.deps
    if (!host.store) {
      return
    }
    endThreadSnoozeOnNews(host.store, row)
    if ((row.state === 'waiting' || row.state === 'blocked') && this.store.hasSnoozes()) {
      const orchestration = bots.agentOrchestrationByPaneKey()
      const snoozeOf = (pane: string) => this.store.snooze(pane)
      for (const pane of threadsAskedByWorker(row, orchestration, snoozeOf)) {
        endThreadSnooze(host.store, pane, Date.now())
      }
    }
  }

  chatTabHidden(sessionId: string): void {
    const paneKey = chatPaneKey(sessionId)
    const [row] = this.deps.agents.readAgentStatusOfPanes([paneKey])
    const chat = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    // A chat without a message yet has no row, and nothing to come back to.
    if (row && chat && !isStructuredWorkerChat(this.deps.orchestration.openedDb, chat)) {
      this.noteSeen(row)
      this.capture(row, threadTurn(row))
    }
  }

  agentEnded({ payload, ...ended }: EnrichedAgentHookEventPayload): void {
    const row = { ...ended, ...payload }
    if (!chatPaneKeySessionId(row.paneKey) && row.executionHost !== 'shared') {
      this.capture(row, threadTurn(row))
    }
    this.lastSeen.delete(row.paneKey)
  }

  async listClosed(revision?: string): Promise<ThreadsListResult> {
    const { host, catalog } = this.deps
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
      platformByRepoId
    })
    const byWorkspace = new Map([...summaries.values()].map((row) => [row.worktreeId, row]))
    const open = this.openKeys()
    const threads = closedThreads(this.store, {
      now: Date.now(),
      summaryOf: (workspace) => byWorkspace.get(workspace),
      isOpen: (record) => open.has(threadKey(record)) || this.stillRuns(record),
      titleOf: this.titles()
    })
    const next = contentSnapshotId(JSON.stringify(threads, withoutCountdowns))
    return next === revision ? { revision: next, unchanged: true } : { revision: next, threads }
  }

  change(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    return this.changes.change(request)
  }

  /** Finds a thread by its id, also one listed before its agent reported a session. */
  private locate(id: string): LocatedThread | undefined {
    const named = (thread: ThreadIdentity) =>
      threadKey(thread) === id || threadKey({ ...thread, provider: undefined }) === id
    const rows = this.openRows()
    const orchestration = this.deps.bots.agentOrchestrationByPaneKey()
    for (const row of rows) {
      const thread = this.identityOf(row)
      if (thread && named(thread) && !orchestration?.[row.paneKey]) {
        const sources = rows.map((other) => ({
          ...other,
          restoredUnconfirmed: other.restoredUnconfirmed || undefined,
          updatedAt: other.evidenceObservedAt ?? other.receivedAt
        }))
        const running = runningPanes(sources, orchestration, Date.now()).has(row.paneKey)
        return { thread, row, running }
      }
    }
    const record = Object.values(this.store.records()).find(named)
    if (!record?.closed) {
      return undefined
    }
    const { choice: _choice, closed: _closed, ...thread } = record
    return { thread, running: false }
  }

  private markRead(pane: string): void {
    const patch = {
      acknowledgedAgentsByPaneKey: { [pane]: Date.now() },
      manuallyUnreadTurnsByPaneKey: { [pane]: null }
    }
    activityMarkRegistryForStore(this.deps.host.store)?.apply(patch)
    this.deps.events.agentList.noteFallback(patch)
  }

  private openRows(): AgentStatusIpcPayload[] {
    const { host, agents } = this.deps
    const asleep = (host.store?.getWorkspaceSessionHostIds() ?? []).flatMap((hostId) =>
      Object.values(host.store?.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey ?? {})
    )
    return agents.paneAgentStatuses.list(undefined, asleep)
  }

  private openKeys(): ReadonlySet<string> {
    return new Set(
      this.openRows().flatMap((row) => {
        const identity = this.identityOf(row)
        return identity ? [threadKey(identity)] : []
      })
    )
  }

  /** Its row can be gone from the lists while it still has its tab. */
  private stillRuns({ chat, pane, provider }: ThreadRecord): boolean {
    if (chat) {
      const chats = getStructuredAgentSessionHost()?.deps.store
      return !!chats && (chats.isSessionTabVisible(chat) || !chats.getConversation(chat))
    }
    const { agents, records } = this.deps
    const identity = agents.readPaneAgentIdentity(pane)
    return (
      !!identity &&
      !identity.ended &&
      identity.status.providerSession?.id === provider &&
      records.hasLiveTerminalForPaneKey(pane)
    )
  }

  private capture(
    row: NamedRow & Pick<AgentStatusIpcPayload, 'prompt' | 'stateStartedAt'>,
    turn: number | undefined
  ): void {
    const seen = this.lastSeen.get(row.paneKey)
    const identity = this.identityOf(row)
    if (!identity || seen?.worker || !isOwnerFiled(row.worktreeId)) {
      return
    }
    if (!identity.chat && !identity.provider) {
      return
    }
    const prior = findThreadRecord(this.store.records(), identity)?.choice
    const deleted = prior?.state === 'deleted'
    if (deleted && choiceHolds(prior, turn) && row.stateStartedAt <= prior.at) {
      return
    }
    const title = seen?.title || getAgentRowPrimaryText({ prompt: row.prompt })
    this.store.put({
      ...identity,
      ...(prior && !deleted ? { choice: prior } : {}),
      closed: {
        title: (title || formatAgentTypeLabel(identity.agent)).slice(0, MAX_TITLE_CHARS),
        at: row.stateStartedAt,
        ...(turn === undefined ? {} : { turn })
      }
    })
  }

  private identityOf(row: NamedRow): ThreadIdentity | undefined {
    return openThreadIdentity(row.paneKey, row.worktreeId, row.agentType, row.providerSession?.id)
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

  /** A chat can be renamed after it closed. */
  private titles(): (record: ThreadRecord) => string {
    const nameOf = this.deps.mail.orchestrationSenderNames.agentRowNamer()
    return ({ chat, workspace, agent, pane, closed }) =>
      (chat &&
        nameOf({
          paneKey: pane,
          tabId: chatPaneAddressTabId(chat),
          worktreeId: workspace,
          agentType: agent
        })) ||
      (closed?.title ?? '')
  }
}
