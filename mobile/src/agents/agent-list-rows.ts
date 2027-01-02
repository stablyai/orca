import {
  AGENT_LIST_STATUS_RANK,
  agentListStatusNeedsYou,
  type AgentListVerdict
} from '#shared/agent-status/presentation/agent-list-status'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  agentDotState,
  agentRowTimeAt,
  type AgentDotState
} from '../worktree/agent-lineage/agent-row-display'
import {
  flattenAgentRowLineage,
  type AgentRowNode
} from '../worktree/agent-lineage/agent-row-lineage'
import type { HomeAgentEntry, HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import { agentListTitle } from './agent-list-row-text'
import { mobileAgentHostKey } from './mobile-agent-host-context'
import { registeredAgentMarksVersion } from './registered-agent-marks'
import {
  rowThread,
  threadPlace,
  type ClosedThreadRow,
  type PendingThread,
  type RowThread,
  type ThreadPlace
} from './threads/row-thread'
import { threadSnoozeDeadline } from './threads/thread-snooze-deadlines'

export type AgentStatusGroup = 'needs-you' | 'failed' | 'working' | 'done' | 'idle'

/** Desktop's status ranks cut into sections; only desktop's waiting-on-you states need the user. */
export function agentStatusGroup(state: AgentDotState): AgentStatusGroup {
  if (agentListStatusNeedsYou(state)) {
    return 'needs-you'
  }
  const rank = AGENT_LIST_STATUS_RANK[state]
  if (rank < AGENT_LIST_STATUS_RANK.working) {
    return 'failed'
  }
  if (rank <= AGENT_LIST_STATUS_RANK.monitoring) {
    return 'working'
  }
  return state === 'idle' ? 'idle' : 'done'
}

export type ListedAgentVerdict = Extract<AgentListVerdict, { listed: true }>

/** The desktop Agents list's row for this agent; undefined when the host sent no verdict. */
export function listedAgentVerdict(agent: RuntimeWorktreeAgentRow): ListedAgentVerdict | undefined {
  return agent.activity?.listed === true ? agent.activity : undefined
}

export type AgentListRow = Readonly<{
  key: string
  hostId: string
  entry: HomeAgentEntry
  title: string
  /** The title names a forked chat, drawn after the fork mark. */
  forked: boolean
  dotState: AgentDotState
  timeAt: number
  /** Orders the Threads page: the person's last message, or `timeAt` from a host that doesn't say. */
  placedAt: number
  /** A copy from a read the desktop no longer backs: it claims no state. */
  stale: boolean
  /** Its desktop isn't connected, so the row can't open. */
  offline: boolean
  /** Its host's read verdict (a relayed host's is its own); undefined when it gave none, so the phone claims nothing. */
  unread?: boolean
  thread?: RowThread
  /** A row's own thread place, or its coordinator's when it is a worker. */
  place: ThreadPlace
  /** A finished turn its host can clear from its Agents list. */
  clearable: boolean
  depth: number
  /** Nested workers in tree order; empty when workers are hidden. */
  workers: readonly AgentListRow[]
}>

export type AgentListInput = Readonly<{
  /** Paired desktops in Home's order. */
  hosts: readonly { id: string }[]
  hostStates: Readonly<Record<string, ConnectionState>>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  now: number
  /** By paired computer: threads whose tab is gone. */
  closedThreads?: Readonly<Record<string, readonly ClosedThreadRow[]>>
  /** Writes sent but not yet read back, by row key. */
  pendingActivity?: Readonly<Record<string, { change: AgentActivityChange; through: number }>>
  /** Changes to threads sent but not yet read back, by thread key. */
  pendingThreads?: Readonly<Record<string, PendingThread>>
}>

/** A read or clear the phone asked its desktop for. */
export type AgentActivityChange = Readonly<{ unread: boolean } | { cleared: true }>

function keyPart(value: string): string {
  return value.replaceAll('%', '%25').replaceAll(':', '%3A')
}

export function agentListRowKey(hostId: string, paneKey: string, server?: string): string {
  return `${keyPart(hostId)}:${server ? `${server}:` : ''}${keyPart(paneKey)}`
}

/** A thread's key across computers, the same open or closed. */
export function threadRowKey(hostId: string, server: string | undefined, id: string): string {
  return agentListRowKey(hostId, id, server)
}

export type HostAgents = {
  hostId: string
  roots: AgentListRow[]
  /** Threads its Agents list leaves out, as one cleared from Activity or whose tab is gone: only the
   *  Threads list shows them. */
  threadsOnly: AgentListRow[]
  live: boolean
  offline: boolean
  seenAt?: number
}

/** The host's agents as this connection reads them now; anything else is what the agents last were. */
export function liveHostAgents(
  info: HostWorktreeInfo | undefined,
  state: ConnectionState | undefined
): readonly HomeAgentEntry[] | undefined {
  return state === 'connected' && !info?.catalogUnavailable ? info?.agents : undefined
}

export function hostAgents(input: AgentListInput, hostId: string): HostAgents {
  const info = input.worktreeInfo[hostId]
  const state = input.hostStates[hostId]
  const connected = state === 'connected'
  const liveAgents = liveHostAgents(info, state)
  const live = liveAgents !== undefined
  // A WSL host's pane keys are its own, so they never meet the desktop's.
  const rowKey = (server: string | undefined, paneKey: string) =>
    agentListRowKey(hostId, paneKey, server)
  const pending = (key: string, entry: HomeAgentEntry) => {
    const write = input.pendingActivity?.[key]
    const verdict = listedAgentVerdict(entry.agent)
    if (
      !write ||
      !verdict ||
      Math.max(verdict.sortAt, entry.agent.stateStartedAt) > write.through
    ) {
      return undefined
    }
    return 'cleared' in write.change && !verdict.clearable ? undefined : write.change
  }
  // Only what the desktop lists, less what the phone just cleared; a cleared agent's workers stay, as roots.
  const pendingThread = (server: string | undefined, id: string) =>
    input.pendingThreads?.[threadRowKey(hostId, server, id)]
  const entries: HomeAgentEntry[] = []
  const unlisted: HomeAgentEntry[] = []
  const known = liveAgents ?? info?.lastSeenAgents ?? info?.agents
  for (const entry of known ?? []) {
    const server = entry.executionHost?.id
    const { thread } = entry.agent
    if (thread && pendingThread(server, thread.id) === 'deleted') {
      continue
    }
    const change = pending(rowKey(server, entry.agent.paneKey), entry)
    if (entry.agent.activity?.listed !== false && !(change && 'cleared' in change)) {
      entries.push(entry)
    } else if (thread) {
      unlisted.push(entry)
    }
  }
  const entryByKey = new Map(
    entries.map((entry) => [rowKey(entry.executionHost?.id, entry.agent.paneKey), entry])
  )
  const detached: AgentListRow[] = []
  const toRow = (
    node: AgentRowNode,
    depth: number,
    server: ExecutionHostId | undefined,
    coordinator?: ThreadPlace
  ): AgentListRow | null => {
    const entry = entryByKey.get(rowKey(server, node.row.paneKey))
    return entry ? entryRow(entry, node.children, depth, coordinator) : null
  }
  const entryRow = (
    entry: HomeAgentEntry,
    children: readonly AgentRowNode[],
    depth: number,
    coordinator?: ThreadPlace
  ): AgentListRow => {
    const { agent } = entry
    const server = entry.executionHost?.id
    const key = rowKey(server, agent.paneKey)
    const verdict = listedAgentVerdict(agent)
    const liveVerdict = live ? verdict : undefined
    const change = pending(key, entry)
    const changing = agent.thread && pendingThread(server, agent.thread.id)
    const thread =
      agent.thread &&
      rowThread(
        agent.thread,
        threadSnoozeDeadline(hostId, server, agent.thread),
        input.now,
        changing === 'deleted' ? undefined : changing
      )
    const place = thread ? threadPlace(thread) : (coordinator ?? 'open')
    // A nested chat with its own thread only stays under its coordinator while both are open.
    const ownDepth =
      coordinator !== undefined && thread && (place !== 'open' || coordinator !== 'open')
        ? 0
        : depth
    // A reopened thread keeps the name it had until something is said, or it is renamed.
    const kept =
      agent.thread?.title?.trim() && (agent.conversationName?.trim() || agent.thread.title)
    // Unchecked wire data: a faulty computer may leave the title out.
    const listed = typeof verdict?.title === 'string' ? verdict.title.trim() : ''
    const title =
      kept?.trim() || listed || agentListTitle(agent, mobileAgentHostKey(hostId, server))
    const timeAt = verdict?.sortAt ?? agentRowTimeAt(agent)
    return {
      key,
      hostId,
      entry,
      title,
      forked: agent.conversationForked === true && title === agent.conversationName?.trim(),
      dotState: !live ? 'idle' : verdict ? verdict.status : agentDotState(agent, input.now),
      timeAt,
      placedAt: agent.placedAt ?? agent.thread?.at ?? timeAt,
      stale: !live,
      offline: !connected,
      // Read state is the host's call; a host that sends none gets no bell and no actions.
      unread: liveVerdict
        ? change && 'unread' in change
          ? change.unread
          : // Done and Snooze read a thread too.
            liveVerdict.unread && (!changing || place === 'open')
        : undefined,
      ...(thread ? { thread } : {}),
      place,
      clearable: liveVerdict?.clearable === true && !agentListStatusNeedsYou(liveVerdict.status),
      depth: ownDepth,
      workers: children.flatMap((child) => descendants(child, ownDepth + 1, server, place))
    }
  }
  const descendants = (
    node: AgentRowNode,
    depth: number,
    server: ExecutionHostId | undefined,
    place: ThreadPlace
  ): AgentListRow[] => {
    const row = toRow(node, depth, server, place)
    if (!row) {
      return []
    }
    if (row.depth === 0) {
      detached.push(row)
      return []
    }
    return [{ ...row, workers: [] }, ...row.workers]
  }
  const byServer = new Map<ExecutionHostId | undefined, HomeAgentEntry[]>()
  for (const entry of entries) {
    const server = entry.executionHost?.id
    const group = byServer.get(server)
    if (group) {
      group.push(entry)
    } else {
      byServer.set(server, [entry])
    }
  }
  // Lineage spans each host (workers often run in other workspaces); the host's own nesting wins.
  const roots = [...byServer].flatMap(([server, hostEntries]) => {
    const lineage = hostEntries.map(({ agent }) => {
      const verdict = listedAgentVerdict(agent)
      return verdict ? { ...agent, parentPaneKey: verdict.childOf ?? null } : agent
    })
    return flattenAgentRowLineage(lineage)
      .filter((node) => node.depth === 0)
      .map((node) => toRow(node, 0, server))
      .filter((row): row is AgentListRow => row !== null)
  })
  roots.push(...detached)
  // A cleared finish was read, so it gets the quiet dot.
  const clearedRow = (entry: HomeAgentEntry): AgentListRow => {
    const row = entryRow(entry, [], 0)
    return row.dotState === 'done' ? { ...row, dotState: 'idle' } : row
  }
  const closed = known ? closedThreadRows(input, hostId, live, connected) : []
  return {
    hostId,
    roots,
    threadsOnly: [...unlisted.map(clearedRow), ...withoutOpen(closed, [...entries, ...unlisted])],
    live,
    offline: !connected,
    seenAt: info?.countsProvenAt
  }
}

type ClosedRows = {
  rows: readonly AgentListRow[]
  live: boolean
  connected: boolean
  pending: AgentListInput['pendingThreads']
  labelsVersion: number
  /** When the first snooze among them ends. */
  until: number
}
const closedRows = new WeakMap<readonly ClosedThreadRow[], ClosedRows>()

/** Threads whose tab is gone, kept until they are read again: other agents' updates make none of them anew. */
function closedThreadRows(
  input: AgentListInput,
  hostId: string,
  live: boolean,
  connected: boolean
): readonly AgentListRow[] {
  const saved = input.closedThreads?.[hostId]
  if (!saved?.length) {
    return []
  }
  const pending = input.pendingThreads
  const labelsVersion = registeredAgentMarksVersion()
  const kept = closedRows.get(saved)
  if (
    kept?.live === live &&
    kept.connected === connected &&
    kept.pending === pending &&
    kept.labelsVersion === labelsVersion &&
    input.now < kept.until
  ) {
    return kept.rows
  }
  let until = Infinity
  const changeOf = ({ thread, entry }: ClosedThreadRow) =>
    pending?.[threadRowKey(hostId, entry.executionHost?.id, thread.id)]
  const listed = pending ? saved.filter((row) => changeOf(row) !== 'deleted') : saved
  const rows = listed.map((row): AgentListRow => {
    const { thread: closed, entry } = row
    const server = entry.executionHost?.id
    const changing = changeOf(row)
    const thread = rowThread(
      closed,
      threadSnoozeDeadline(hostId, server, closed),
      input.now,
      changing === 'deleted' ? undefined : changing
    )
    until = Math.min(until, thread.until ?? Infinity)
    return {
      key: agentListRowKey(hostId, entry.agent.paneKey, server),
      hostId,
      entry,
      title: agentListTitle(entry.agent, mobileAgentHostKey(hostId, server)),
      forked: false,
      dotState: 'idle',
      timeAt: closed.at,
      placedAt: closed.at,
      stale: !live,
      offline: !connected,
      thread,
      place: threadPlace(thread),
      clearable: false,
      depth: 0,
      workers: []
    }
  })
  closedRows.set(saved, { rows, live, connected, pending, labelsVersion, until })
  return rows
}

/** A reopened thread keeps its id, so its open row stands for both until the closed ones are read again. */
function withoutOpen(
  closed: readonly AgentListRow[],
  open: readonly HomeAgentEntry[]
): AgentListRow[] {
  if (closed.length === 0) {
    return []
  }
  const ids = new Map<string | undefined, Set<string>>()
  for (const { agent, executionHost } of open) {
    if (agent.thread) {
      const server = executionHost?.id
      ids.set(server, (ids.get(server) ?? new Set()).add(agent.thread.id))
    }
  }
  return closed.filter(
    ({ thread, entry }) => !thread || !ids.get(entry.executionHost?.id)?.has(thread.id)
  )
}

export function everyRow(roots: readonly AgentListRow[]): AgentListRow[] {
  return roots.flatMap((row) => [row, ...row.workers])
}

export const asTopLevel = (row: AgentListRow): AgentListRow =>
  row.depth === 0 && row.workers.length === 0 ? row : { ...row, depth: 0, workers: [] }

const newestFirst = (a: AgentListRow, b: AgentListRow): number => b.timeAt - a.timeAt

/**
 * Desktop's status rank, except that every Done state shares `done`'s: a row cut to its first slice must
 * show the agent that just finished, not older interrupted or unverifiable ones.
 */
function agentListSortRank(state: AgentDotState): number {
  return agentStatusGroup(state) === 'done'
    ? AGENT_LIST_STATUS_RANK.done
    : AGENT_LIST_STATUS_RANK[state]
}

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Desktop's status order, newest first within a status; ties by computer, then pane, so every view agrees. */
export const byStatusThenRecent = (a: AgentListRow, b: AgentListRow): number =>
  agentListSortRank(a.dotState) - agentListSortRank(b.dotState) ||
  newestFirst(a, b) ||
  compareText(a.hostId, b.hostId) ||
  compareText(a.key, b.key)

/** Desktop's thread order under any heading, so a row the person wrote to stays put while its agent works. */
export const byLastMessage = (a: AgentListRow, b: AgentListRow): number =>
  b.placedAt - a.placedAt || compareText(a.hostId, b.hostId) || compareText(a.key, b.key)

/** A named group's order: what needs the user first, each part by last message. */
export const byNeedsYouThenLastMessage = (a: AgentListRow, b: AgentListRow): number =>
  Number(rowNeedsYou(b)) - Number(rowNeedsYou(a)) || byLastMessage(a, b)

const placedOrReturnedAt = ({ placedAt, thread }: AgentListRow): number =>
  Math.max(placedAt, thread?.returnedAt ?? 0)

/** Recent's order: a thread that woke or was reopened comes back at the top, until a later message elsewhere. */
export const byReturnOrLastMessage = (a: AgentListRow, b: AgentListRow): number =>
  placedOrReturnedAt(b) - placedOrReturnedAt(a) || byLastMessage(a, b)

/** Desktop's status lanes, which hold everything that needs the user in one, by last message in each. */
export const byLaneThenLastMessage = (a: AgentListRow, b: AgentListRow): number =>
  (rowNeedsYou(a) && rowNeedsYou(b)
    ? 0
    : agentListSortRank(a.dotState) - agentListSortRank(b.dotState)) || byLastMessage(a, b)

/** The time a row shows: when it was marked done, else its last activity. */
export const agentRowShownAt = (row: AgentListRow): number =>
  row.thread?.doneAt ?? row.thread?.at ?? row.timeAt

/** Snoozed by when each comes back, Done with the last one marked first. */
export const byThreadPlace = (a: AgentListRow, b: AgentListRow): number =>
  (a.place === 'snoozed'
    ? (a.thread?.until ?? Number.MAX_SAFE_INTEGER) - (b.thread?.until ?? Number.MAX_SAFE_INTEGER)
    : agentRowShownAt(b) - agentRowShownAt(a)) || compareText(a.key, b.key)

/** A snoozed thread waits its time out, so it asks nothing until it wakes. */
export function rowNeedsYou(row: AgentListRow): boolean {
  return row.place === 'open' && !row.stale && agentStatusGroup(row.dotState) === 'needs-you'
}

/** The row's group, for a kept copy as of `readAt`. */
function lastReadGroup(row: AgentListRow, readAt: number): AgentStatusGroup {
  const { agent } = row.entry
  return agentStatusGroup(
    row.stale ? (listedAgentVerdict(agent)?.status ?? agentDotState(agent, readAt)) : row.dotState
  )
}

/** When its computer was last read: an old computer's agents fade by the clock, which says nothing once it is away. */
const lastReadAt = ({ worktreeInfo, now }: AgentListInput, row: AgentListRow): number =>
  worktreeInfo[row.hostId]?.countsProvenAt ?? now

/** Working now, or when its computer was last read. */
export function rowWorks(row: AgentListRow, now: number): boolean {
  return lastReadGroup(row, now) === 'working'
}

/** Agents that need the user, workers included, and those that did when their computer was last read. */
export function selectWaitingAgents(input: AgentListInput): AgentListRow[] {
  return input.hosts
    .flatMap((host) => everyRow(hostAgents(input, host.id).roots))
    .filter(
      (row) => row.place === 'open' && lastReadGroup(row, lastReadAt(input, row)) === 'needs-you'
    )
    .map(asTopLevel)
    .sort(byStatusThenRecent)
}

/**
 * Agents that need the user or are working, workers included: Feed's Active rows. A computer still
 * reaching (`reaching`) keeps the rows its lost read last showed active, stale, so they hold their place.
 */
export function selectActiveAgents(
  input: AgentListInput,
  reaching: (hostId: string) => boolean = () => false
): AgentListRow[] {
  return input.hosts
    .flatMap((host) => everyRow(hostAgents(input, host.id).roots))
    .filter((row) => {
      const group = lastReadGroup(row, lastReadAt(input, row))
      return (
        row.place === 'open' &&
        (group === 'needs-you' || group === 'working') &&
        (!row.stale || reaching(row.hostId))
      )
    })
    .map(asTopLevel)
    .sort(byStatusThenRecent)
}

export function countAgentsNeedingYouByHost(
  rows: readonly AgentListRow[]
): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const row of rows) {
    counts[row.hostId] = (counts[row.hostId] ?? 0) + 1
  }
  return counts
}
