import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneAddressTabId, chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type {
  AgentSessionArchiveResult,
  AgentSessionSidebarChatRow,
  AgentSessionSidebarListResult,
  AgentSessionUnarchiveResult
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-sidebar-params'
import {
  choiceHolds,
  closedThreadDoneAt,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { clearedInto } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError } from '../rpc/core'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup
} from '../workspaces/process-listing/runtime-worktree-summary-paths'
import { closeThreadPane } from './close-thread-pane'
import { listsThreads, loosePath } from './closed-thread-list'
import { runningPanes, withChatFacts } from './open-thread-states'
import type { ThreadChanges } from './thread-changes'
import type { ThreadRecordStore } from './thread-record-store'
import type { ThreadsDeps } from './threads-contract'

const MAX_TITLE_CHARS = 200

type RowNamer = ReturnType<ThreadsDeps['mail']['orchestrationSenderNames']['agentRowNamer']>

function chatIdentity(conv: AgentSessionConversationView): ThreadIdentity {
  return {
    workspace: conv.location.workspaceId,
    agent: conv.provider,
    chat: conv.sessionId,
    pane: chatPaneKey(conv.sessionId)
  }
}

function resolveChatTitle(
  conv: AgentSessionConversationView,
  record: ThreadRecord | undefined,
  row: AgentStatusIpcPayload | undefined,
  namer: RowNamer
): string {
  const named =
    conv.conversationName ||
    namer({
      paneKey: chatPaneKey(conv.sessionId),
      tabId: chatPaneAddressTabId(conv.sessionId),
      worktreeId: conv.location.workspaceId,
      agentType: conv.provider
    }) ||
    record?.last?.title ||
    conv.lastTurn?.prompt ||
    (row ? getAgentRowPrimaryText({ prompt: row.prompt }) : '') ||
    formatAgentTypeLabel(conv.provider)
  return named.slice(0, MAX_TITLE_CHARS)
}

function isArchivedChat(input: {
  store: ThreadRecordStore
  identity: ThreadIdentity
  record: ThreadRecord | undefined
  statusRow: AgentStatusIpcPayload | undefined
  openTab: boolean
  running: boolean
  now: number
}): { archived: boolean; archivedAt?: number } {
  const { store, identity, record, statusRow, openTab, running, now } = input
  const turn = threadTurn(statusRow) ?? record?.last?.turn
  const snooze = store.savedSnooze(identity)
    ? store.snoozeState(identity, statusRow ? withChatFacts(statusRow) : undefined, now)
    : undefined
  const snoozedOrWoke = Boolean(snooze && ('until' in snooze || !snooze.seen))
  const heldChoice = choiceHolds(record?.choice, turn) ? record?.choice : undefined
  if (openTab) {
    const done = !snoozedOrWoke && !running && heldChoice?.state === 'done'
    return done
      ? { archived: true, archivedAt: heldChoice.doneAt ?? heldChoice.at }
      : { archived: false }
  }
  if (heldChoice?.state === 'done' && !snoozedOrWoke) {
    return { archived: true, archivedAt: heldChoice.doneAt ?? heldChoice.at }
  }
  if (record?.last && !snoozedOrWoke) {
    const returnedAt = Math.max(
      snooze && 'returnedAt' in snooze ? (snooze.returnedAt ?? 0) : 0,
      record.choice?.returnedAt ?? 0
    )
    const settledAt = closedThreadDoneAt(record, now, returnedAt)
    if (settledAt !== undefined) {
      return { archived: true, archivedAt: settledAt }
    }
  }
  return { archived: false }
}

function ensureChatThreadLook(
  store: ThreadRecordStore,
  conv: AgentSessionConversationView,
  row: AgentStatusIpcPayload | undefined,
  namer: RowNamer
): void {
  const identity = chatIdentity(conv)
  const existing = findThreadRecord(store.records(), identity)
  if (existing?.last) {
    return
  }
  const turn = threadTurn(row)
  store.put({
    ...identity,
    ...(existing?.choice ? { choice: existing.choice } : {}),
    ...(existing?.reopenedAt !== undefined ? { reopenedAt: existing.reopenedAt } : {}),
    last: {
      title: resolveChatTitle(conv, existing, row, namer),
      at: row?.stateStartedAt ?? conv.lastTurn?.at ?? conv.updatedAt,
      ...(turn === undefined ? {} : { turn })
    }
  })
}

function assertSidebarManageableChat(
  deps: Pick<ThreadsDeps, 'bots'>,
  conv: AgentSessionConversationView
): void {
  const pane = chatPaneKey(conv.sessionId)
  if (
    !isOwnerFiled(conv.location.workspaceId) ||
    deps.bots.botOfWorkspace(conv.location.workspaceId) ||
    deps.bots.agentOrchestrationByPaneKey()?.[pane] !== undefined
  ) {
    throw new InvalidArgumentError(
      'Only project sidebar chats can be archived or unarchived with this command.'
    )
  }
}

function isUnusedClosedChat(
  conv: AgentSessionConversationView,
  openTab: boolean,
  statusRow: AgentStatusIpcPayload | undefined,
  record: ThreadRecord | undefined
): boolean {
  return (
    !openTab &&
    !statusRow &&
    conv.neverStarted &&
    !conv.lastTurn &&
    !conv.conversationName &&
    !record?.last &&
    !record?.choice
  )
}

type SidebarListContext = {
  hostId: string
  isDeleted: (sessionId: string) => boolean
  isTabVisible: (sessionId: string) => boolean
  store: ThreadRecordStore
  bots: ThreadsDeps['bots']
  orchestration: ReturnType<ThreadsDeps['bots']['agentOrchestrationByPaneKey']>
  summaryOf: (workspace: string) => RuntimeWorktreePsSummary | undefined
  rowByPane: ReadonlyMap<string, AgentStatusIpcPayload>
  running: ReadonlySet<string>
  namer: RowNamer
  targetLoose: string | null
  includeArchived: boolean
  now: number
}

function projectSidebarChatRow(
  conv: AgentSessionConversationView,
  ctx: SidebarListContext
): AgentSessionSidebarChatRow | null {
  if (
    conv.location.executionHostId !== ctx.hostId ||
    ctx.isDeleted(conv.sessionId) ||
    clearedInto(conv) !== null
  ) {
    return null
  }
  const workspaceId = conv.location.workspaceId
  const pane = chatPaneKey(conv.sessionId)
  if (
    !isOwnerFiled(workspaceId) ||
    ctx.bots.botOfWorkspace(workspaceId) ||
    ctx.orchestration?.[pane] !== undefined ||
    (ctx.targetLoose !== null && loosePath(workspaceId) !== ctx.targetLoose)
  ) {
    return null
  }
  const summary = ctx.summaryOf(workspaceId)
  if (summary && !listsThreads(summary)) {
    return null
  }
  const identity = chatIdentity(conv)
  const record = findThreadRecord(ctx.store.records(), identity)
  if (record?.choice?.state === 'deleted') {
    return null
  }
  const openTab = ctx.isTabVisible(conv.sessionId)
  const statusRow = ctx.rowByPane.get(pane)
  if (isUnusedClosedChat(conv, openTab, statusRow, record)) {
    return null
  }
  const { archived, archivedAt } = isArchivedChat({
    store: ctx.store,
    identity,
    record,
    statusRow,
    openTab,
    running: ctx.running.has(pane),
    now: ctx.now
  })
  if (!ctx.includeArchived && archived) {
    return null
  }
  const lastActivityAt = Math.max(
    statusRow?.stateStartedAt ?? 0,
    conv.lastTurn?.at ?? 0,
    record?.last?.at ?? 0,
    conv.updatedAt
  )
  return {
    sessionId: conv.sessionId,
    worktreeId: summary?.worktreeId ?? workspaceId,
    ...(summary?.displayName ? { workspace: summary.displayName } : {}),
    ...(summary?.repo ? { repo: summary.repo } : {}),
    provider: conv.provider,
    title: resolveChatTitle(conv, record, statusRow, ctx.namer),
    openTab,
    archived,
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    ephemeral: conv.ephemeral === true,
    launchedByAgent: conv.launchedByAgent === true,
    parentSessionId: conv.parentSessionId ?? null,
    ...(statusRow ? { state: statusRow.state } : {}),
    updatedAt: Math.max(conv.updatedAt, record?.choice?.at ?? 0),
    lastActivityAt
  }
}

export async function listSidebarChats(
  deps: ThreadsDeps,
  store: ThreadRecordStore,
  params: { worktreeId?: string; includeArchived?: boolean }
): Promise<AgentSessionSidebarListResult> {
  const chatStore = getStructuredAgentSessionHost()?.deps.store
  if (!chatStore) {
    return { chats: [] }
  }
  const conversations = chatStore.listConversations()
  if (conversations.length === 0) {
    return { chats: [] }
  }
  const { worktrees, platformByRepoId } = deps.catalog.visibleResolvedWorktreeSnapshot(
    await deps.catalog.listResolvedWorktreeSnapshot(),
    true,
    true
  )
  const { buildRuntimeWorktreePsSummaries } =
    await import('../workspaces/process-listing/runtime-worktree-ps-summaries')
  const named = new Set(conversations.map((conv) => loosePath(conv.location.workspaceId)))
  const summaries = buildRuntimeWorktreePsSummaries({
    store: deps.host.store,
    resolvedWorktrees: worktrees.filter((worktree) => !worktree.orchestrationProvenance),
    lists: (worktreeId) => named.has(loosePath(worktreeId)),
    platformByRepoId
  })
  const summaryLookup = createRuntimeWorktreePsSummaryLookup(summaries, () =>
    buildRuntimeWorktreeSummaryPathIndex(summaries, platformByRepoId)
  )
  const statusList = deps.agents.paneAgentStatuses.list()
  const orchestration = deps.bots.agentOrchestrationByPaneKey()
  const now = Date.now()
  const listContext: SidebarListContext = {
    hostId: chatStore.hostId,
    isDeleted: (sessionId) => chatStore.deletedChats.hasSession(sessionId),
    isTabVisible: (sessionId) => chatStore.isSessionTabVisible(sessionId),
    store,
    bots: deps.bots,
    orchestration,
    summaryOf: (workspace) => summaryLookup(workspace) ?? undefined,
    rowByPane: new Map(statusList.map((row) => [row.paneKey, row])),
    running: runningPanes(
      statusList.map((row) => ({
        ...row,
        restoredUnconfirmed: row.restoredUnconfirmed || undefined,
        updatedAt: row.evidenceObservedAt ?? row.receivedAt
      })),
      orchestration,
      now
    ),
    namer: deps.mail.orchestrationSenderNames.agentRowNamer(),
    targetLoose: params.worktreeId ? loosePath(params.worktreeId) : null,
    includeArchived: params.includeArchived === true,
    now
  }
  const chats = conversations
    .flatMap((conv) => {
      const row = projectSidebarChatRow(conv, listContext)
      return row ? [row] : []
    })
    .sort((left, right) =>
      right.lastActivityAt !== left.lastActivityAt
        ? right.lastActivityAt - left.lastActivityAt
        : left.sessionId.localeCompare(right.sessionId)
    )
  return { chats }
}

export async function archiveSidebarChat(
  deps: ThreadsDeps,
  store: ThreadRecordStore,
  changes: ThreadChanges,
  conv: AgentSessionConversationView
): Promise<AgentSessionArchiveResult> {
  assertSidebarManageableChat(deps, conv)
  const identity = chatIdentity(conv)
  const [statusRow] = deps.agents.readAgentStatusOfPanes([identity.pane])
  const chatStore = getStructuredAgentSessionHost()?.deps.store
  const openTab = chatStore?.isSessionTabVisible(conv.sessionId) ?? false
  const record = findThreadRecord(store.records(), identity)
  const already =
    !openTab &&
    isArchivedChat({
      store,
      identity,
      record,
      statusRow,
      openTab: false,
      running: false,
      now: Date.now()
    }).archived
  const namer = deps.mail.orchestrationSenderNames.agentRowNamer()
  ensureChatThreadLook(store, conv, statusRow, namer)
  const result = await changes.change({ id: threadKey(identity), action: 'done' })
  let closed = Boolean(result.closed)
  // A slept open chat tab may have no status row for ThreadChanges.closeDone; close it cleanly if still visible.
  if (!closed && chatStore?.isSessionTabVisible(conv.sessionId)) {
    const closeResult = await closeThreadPane(deps, identity, {
      current: () => true,
      onlyIfIdle: true
    })
    if (closeResult === 'failed') {
      throw new Error('thread_close_failed')
    }
    closed = closeResult === 'closed'
  }
  return {
    sessionId: conv.sessionId,
    worktreeId: conv.location.workspaceId,
    archived: true,
    closed,
    alreadyArchived: already && !closed
  }
}

export async function unarchiveSidebarChat(
  deps: ThreadsDeps,
  store: ThreadRecordStore,
  changes: ThreadChanges,
  conv: AgentSessionConversationView
): Promise<AgentSessionUnarchiveResult> {
  assertSidebarManageableChat(deps, conv)
  const identity = chatIdentity(conv)
  const [statusRow] = deps.agents.readAgentStatusOfPanes([identity.pane])
  const chatStore = getStructuredAgentSessionHost()?.deps.store
  const openTab = chatStore?.isSessionTabVisible(conv.sessionId) ?? false
  const record = findThreadRecord(store.records(), identity)
  const wasArchived = isArchivedChat({
    store,
    identity,
    record,
    statusRow,
    openTab,
    running: false,
    now: Date.now()
  }).archived
  const namer = deps.mail.orchestrationSenderNames.agentRowNamer()
  ensureChatThreadLook(store, conv, statusRow, namer)
  await changes.change({ id: threadKey(identity), action: 'reopen' })
  return {
    sessionId: conv.sessionId,
    worktreeId: conv.location.workspaceId,
    archived: false,
    alreadyUnarchived: !wasArchived
  }
}
