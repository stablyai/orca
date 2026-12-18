import {
  AGENT_LIST_STATUS_RANK,
  agentListStatusNeedsYou,
  type AgentListVerdict
} from '../../../src/shared/agent-status/presentation/agent-list-status'
import {
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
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
  /** A copy from a read the desktop no longer backs: it claims no state. */
  stale: boolean
  /** Its desktop isn't connected, so the row can't open. */
  offline: boolean
  /** Its host's read verdict (a relayed host's is its own); undefined when it gave none, so the phone claims nothing. */
  unread?: boolean
  /** A finished turn its host can clear from its Agents list. */
  clearable: boolean
  depth: number
  /** Nested workers in tree order; empty when workers are hidden. */
  workers: readonly AgentListRow[]
}>

export type AgentExecutionHost = Readonly<{
  computerId: string
  id: ExecutionHostId
  /** SSH targets are relative to the server that owns the connection. */
  via?: ExecutionHostId
  /** Keep the name while the selected host has no sessions. */
  label: string
  installationId?: string
  runtimeId?: string
}>

export type AgentListInput = Readonly<{
  /** Paired desktops in Home's order. */
  hosts: readonly { id: string; name?: string }[]
  hostStates: Readonly<Record<string, ConnectionState>>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  now: number
  agentHostDetails?: (
    computerId: string,
    id: ExecutionHostId
  ) => { installationId?: string; runtimeId?: string; label?: string } | undefined
  /** Writes sent but not yet read back, by row key. */
  pendingActivity?: Readonly<Record<string, { change: AgentActivityChange; through: number }>>
}>

/** A read or clear the phone asked its desktop for. */
export type AgentActivityChange = Readonly<{ unread: boolean } | { cleared: true }>

function keyPart(value: string): string {
  return value.replaceAll('%', '%25').replaceAll(':', '%3A')
}

export function agentListRowKey(hostId: string, paneKey: string, server?: string): string {
  return `${keyPart(hostId)}:${server ? `${server}:` : ''}${keyPart(paneKey)}`
}

export type HostAgents = {
  hostId: string
  roots: AgentListRow[]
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

function pendingChange(input: AgentListInput, key: string, entry: HomeAgentEntry) {
  const write = input.pendingActivity?.[key]
  const verdict = listedAgentVerdict(entry.agent)
  if (!write || !verdict || Math.max(verdict.sortAt, entry.agent.stateStartedAt) > write.through) {
    return undefined
  }
  return 'cleared' in write.change && !verdict.clearable ? undefined : write.change
}

function listedAgentEntries(input: AgentListInput, hostId: string): HomeAgentEntry[] {
  const info = input.worktreeInfo[hostId]
  const liveAgents = liveHostAgents(info, input.hostStates[hostId])
  // Only what the desktop lists, less what the phone just cleared; a cleared agent's workers stay, as roots.
  return (liveAgents ?? info?.lastSeenAgents ?? info?.agents ?? []).filter((entry) => {
    const key = agentListRowKey(hostId, entry.agent.paneKey, entry.executionHost?.id)
    const change = pendingChange(input, key, entry)
    return entry.agent.activity?.listed !== false && !(change && 'cleared' in change)
  })
}

export function agentHostScope({ executionHost, workspaceHostId }: HomeAgentEntry) {
  if (workspaceHostId?.startsWith('ssh:')) {
    return { id: workspaceHostId, via: executionHost?.id }
  }
  return { id: executionHost?.id ?? workspaceHostId ?? LOCAL_EXECUTION_HOST_ID }
}

export function agentHostSources(
  input: AgentListInput,
  hostFilter: string | null,
  saved: AgentExecutionHost | null
) {
  const available: AgentExecutionHost[] = []
  const computers = new Map<string, HomeAgentEntry[]>()
  for (const { id: computerId, name = computerId } of input.hosts) {
    const included = hostFilter === null || hostFilter === computerId
    // Resolve across computers first so narrowing Computer can't make a clone look unique.
    if (!included && (!saved?.installationId || !saved.runtimeId)) {
      continue
    }
    const entries = listedAgentEntries(input, computerId)
    if (included) {
      computers.set(computerId, entries)
    }
    const seen = new Set<string>()
    for (const entry of entries) {
      const { id, via } = agentHostScope(entry)
      const key = via ? JSON.stringify([via, id]) : id
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      // SSH target IDs belong to the owning installation, even when reached directly.
      const owner = via ?? (id.startsWith('ssh:') ? LOCAL_EXECUTION_HOST_ID : id)
      const { installationId, runtimeId } = input.agentHostDetails?.(computerId, owner) ?? {}
      let label = entry.executionHost?.label
      if (via) {
        label = `${getExecutionHostLabel(id)} · ${label}`
      } else if (!label) {
        label =
          id === LOCAL_EXECUTION_HOST_ID
            ? name
            : (input.agentHostDetails?.(computerId, id)?.label ?? getExecutionHostLabel(id))
      }
      available.push({ computerId, id, via, label, installationId, runtimeId })
    }
  }
  return { available, computers }
}

export function hostAgents(
  input: AgentListInput,
  hostId: string,
  entries = listedAgentEntries(input, hostId)
): HostAgents {
  const info = input.worktreeInfo[hostId]
  const state = input.hostStates[hostId]
  const connected = state === 'connected'
  const live = liveHostAgents(info, state) !== undefined
  const entryByKey = new Map(
    entries.map((row) => [agentListRowKey(hostId, row.agent.paneKey, row.executionHost?.id), row])
  )
  const toRow = (
    node: AgentRowNode,
    depth: number,
    server: string | undefined
  ): AgentListRow | null => {
    const key = agentListRowKey(hostId, node.row.paneKey, server)
    const entry = entryByKey.get(key)
    if (!entry) {
      return null
    }
    const { agent } = entry
    const verdict = listedAgentVerdict(agent)
    const liveVerdict = live ? verdict : undefined
    const change = pendingChange(input, key, entry)
    const title = verdict?.title.trim() || agentListTitle(agent)
    return {
      key,
      hostId,
      entry,
      title,
      forked: agent.conversationForked === true && title === agent.conversationName?.trim(),
      dotState: !live ? 'idle' : verdict ? verdict.status : agentDotState(agent, input.now),
      timeAt: verdict?.sortAt ?? agentRowTimeAt(agent),
      stale: !live,
      offline: !connected,
      // Read state is the host's call; a host that sends none gets no bell and no actions.
      unread: liveVerdict
        ? change && 'unread' in change
          ? change.unread
          : liveVerdict.unread
        : undefined,
      clearable: liveVerdict?.clearable === true && !agentListStatusNeedsYou(liveVerdict.status),
      depth,
      workers: node.children.flatMap((child) => descendants(child, depth + 1, server))
    }
  }
  const descendants = (
    node: AgentRowNode,
    depth: number,
    server: string | undefined
  ): AgentListRow[] => {
    const row = toRow(node, depth, server)
    return row ? [{ ...row, workers: [] }, ...row.workers] : []
  }
  const byServer = new Map<string | undefined, HomeAgentEntry[]>()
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
  return { hostId, roots, live, offline: !connected, seenAt: info?.countsProvenAt }
}

export function everyRow(roots: readonly AgentListRow[]): AgentListRow[] {
  return roots.flatMap((row) => [row, ...row.workers])
}

export const asTopLevel = (row: AgentListRow): AgentListRow => ({ ...row, depth: 0, workers: [] })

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

export function rowNeedsYou(row: AgentListRow): boolean {
  return !row.stale && agentStatusGroup(row.dotState) === 'needs-you'
}

/** Live agents that need the user, workers included: Feed's rows and both badge counts. */
export function selectAgentsNeedingYou(input: AgentListInput): AgentListRow[] {
  return input.hosts
    .flatMap((host) => everyRow(hostAgents(input, host.id).roots))
    .filter(rowNeedsYou)
    .map(asTopLevel)
    .sort(byStatusThenRecent)
}

const isActiveGroup = (state: AgentDotState): boolean => {
  const group = agentStatusGroup(state)
  return group === 'needs-you' || group === 'working'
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
    .filter((row) =>
      row.stale
        ? reaching(row.hostId) &&
          isActiveGroup(
            listedAgentVerdict(row.entry.agent)?.status ?? agentDotState(row.entry.agent, input.now)
          )
        : isActiveGroup(row.dotState)
    )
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
