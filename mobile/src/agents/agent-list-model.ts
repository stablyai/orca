import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import { getSshTargetIdForExecutionHost } from '../../../src/shared/execution-host/execution-host'
import { toComposedSearchQuery } from '../../../src/shared/quick-open/quick-open-path-search'
import { agentListEntryMatches } from './agent-list-row-text'
import {
  agentHostScope,
  agentHostSources,
  agentStatusGroup,
  asTopLevel,
  byStatusThenRecent,
  compareText,
  everyRow,
  hostAgents,
  listedAgentVerdict,
  liveHostAgents,
  rowNeedsYou,
  type AgentExecutionHost,
  type AgentListInput,
  type AgentListRow,
  type AgentStatusGroup,
  type HostAgents
} from './agent-list-rows'

export const AGENT_LIST_GROUP_BY_CHOICES = [
  'status',
  'workspace',
  'project',
  'agent',
  'desktop'
] as const

export type AgentListGroupBy = (typeof AGENT_LIST_GROUP_BY_CHOICES)[number]

export type AgentListView = Readonly<{
  executionHost: AgentExecutionHost | null
  groupBy: AgentListGroupBy
  showWorkers: boolean
  unreadOnly: boolean
}>

export const DEFAULT_AGENT_LIST_VIEW: AgentListView = {
  executionHost: null,
  groupBy: 'status',
  showWorkers: true,
  unreadOnly: false
}

export type AgentListSectionKind =
  | AgentStatusGroup
  | 'workspace'
  | 'project'
  | 'agent'
  | 'desktop'
  | 'search'

export type AgentListSection = Readonly<{
  key: string
  kind: AgentListSectionKind
  /** The workspace, project or agent a data-named section is for. */
  title?: string
  hostId?: string
  /** Every row, in row order; the list window decides how many are handed to the screen. */
  rows: readonly AgentListRow[]
  /** A desktop whose rows are last seen, and when they were read. */
  lastSeen?: Readonly<{ offline: boolean; at?: number }>
  /** What each row's footer names; the section header names the rest. */
  footer: 'workspace' | 'agent'
  nameDesktop: boolean
}>

type GroupDraft = { key: string; title?: string; hostId?: string; rows: AgentListRow[] }

function groupRows(
  rows: readonly AgentListRow[],
  keyOf: (row: AgentListRow) => Omit<GroupDraft, 'rows'>
): GroupDraft[] {
  const groups = new Map<string, GroupDraft>()
  for (const row of rows) {
    const draft = keyOf(row)
    const group = groups.get(draft.key)
    if (group) {
      group.rows.push(row)
    } else {
      groups.set(draft.key, { ...draft, rows: [row] })
    }
  }
  return [...groups.values()]
}

// Groups with something that needs the user lead, then the most recently active; ties by computer, then key.
function sortByUrgencyThenRecent(drafts: readonly GroupDraft[]): GroupDraft[] {
  return drafts
    .map((group) => ({
      group,
      urgent: group.rows.some(rowNeedsYou) ? 0 : 1,
      latest: group.rows.reduce((latest, row) => Math.max(latest, row.timeAt), -Infinity)
    }))
    .sort(
      (a, b) =>
        a.urgent - b.urgent ||
        b.latest - a.latest ||
        compareText(a.group.hostId ?? '', b.group.hostId ?? '') ||
        compareText(a.group.key, b.group.key)
    )
    .map(({ group }) => group)
}

const STATUS_SECTIONS: readonly AgentStatusGroup[] = [
  'needs-you',
  'failed',
  'working',
  'done',
  'idle'
]

function resolveSelection(
  { worktreeInfo, hostStates }: AgentListInput,
  options: AgentExecutionHost[],
  saved: AgentExecutionHost,
  hostFilter: string | null
) {
  const { computerId, id, installationId, runtimeId } = saved
  const exact = options.find(
    (host) =>
      host.computerId === computerId &&
      host.id === id &&
      host.via === saved.via &&
      (!installationId || !host.installationId || host.installationId === installationId)
  )
  const live = (key: string) => liveHostAgents(worktreeInfo[key], hostStates[key]) !== undefined
  if (!installationId || !runtimeId || (exact && (live(computerId) || computerId === hostFilter))) {
    return exact
  }
  // Home swaps relay and direct routes. Cloned stores can share an installation, so never guess.
  const target = getSshTargetIdForExecutionHost(id)
  const matches = options.filter(
    (host) =>
      host.installationId === installationId &&
      host.runtimeId === runtimeId &&
      getSshTargetIdForExecutionHost(host.id) === target &&
      live(host.computerId)
  )
  return matches.length === 1 ? matches[0] : exact
}

export function buildAgentList(
  input: AgentListInput,
  options: Readonly<{ view: AgentListView; hostFilter: string | null; query: string }>
) {
  const { view, hostFilter } = options
  const saved = view.executionHost
  const { available, computers } = agentHostSources(input, hostFilter, saved)
  const match = saved && resolveSelection(input, available, saved, hostFilter)
  const selected = match ?? saved
  const missing = !!saved && (!match || !computers.has(match.computerId))
  const choices =
    hostFilter === null ? available : available.filter((h) => h.computerId === hostFilter)
  const executionHosts = { options: choices, selected, missing }
  const hosts: HostAgents[] = []
  for (const [id, entries] of computers) {
    if (missing || (selected && selected.computerId !== id)) {
      continue
    }
    // A worker can run on another host. Filter before nesting it under its coordinator.
    const rows = selected
      ? entries.filter((entry) => {
          const { id, via } = agentHostScope(entry)
          return id === selected.id && via === selected.via
        })
      : entries
    hosts.push(hostAgents(input, id, rows))
  }
  // With no desktop read this session, an empty list says nothing about running agents.
  const scope = { anyLive: hosts.some((host) => host.live), executionHosts }
  const nameDesktop = input.hosts.length > 1 && hostFilter === null
  const query = toComposedSearchQuery(options.query.trim())

  // Unread is the desktop's verdict, or a relayed host's own. Rows with neither stay: hiding them
  // would claim they were read. A coordinator stays for its unread worker.
  const isUnread = (row: AgentListRow) => (row.unread ?? row.hostUnread) === true
  const shown = (row: AgentListRow) =>
    !view.unreadOnly ||
    isUnread(row) ||
    (row.unread === undefined && !listedAgentVerdict(row.entry.agent)) ||
    row.workers.some(isUnread)
  // `flat`: each agent under its own status, as desktop's Status grouping lists them.
  const topLevel = (host: HostAgents, flat = false): AgentListRow[] => {
    if (query.lower) {
      // A match is shown on its own; its coordinator may not match.
      return everyRow(host.roots)
        .filter((row) => agentListEntryMatches(row.entry, query))
        .map(asTopLevel)
        .filter(shown)
    }
    if (!view.showWorkers) {
      // Desktop hides a finished worker and lists a live one on its own; without its verdict, only
      // a worker that needs the user shows.
      return everyRow(host.roots)
        .filter((row) => {
          const verdict = listedAgentVerdict(row.entry.agent)
          return verdict ? !verdict.foldedChild : row.depth === 0 || rowNeedsYou(row)
        })
        .map(asTopLevel)
        .filter(shown)
    }
    if (flat) {
      return everyRow(host.roots).map(asTopLevel).filter(shown)
    }
    // A worker that needs the user can't hide inside a folded coordinator.
    const surfaced = host.roots.flatMap((root) => root.workers.filter(rowNeedsYou).map(asTopLevel))
    return [...host.roots, ...surfaced].filter(shown)
  }

  const section = (
    draft: GroupDraft,
    kind: AgentListSectionKind,
    footer: AgentListSection['footer'],
    names: boolean
  ): AgentListSection => ({
    ...draft,
    kind,
    rows: [...draft.rows].sort(byStatusThenRecent),
    footer,
    nameDesktop: names
  })

  // Search is one flat list in row order whatever the grouping; last-seen rows rank as idle, so sort last.
  if (query.lower) {
    const rows = hosts.flatMap((host) => topLevel(host))
    return {
      sections:
        rows.length > 0
          ? [section({ key: 'search', rows }, 'search', 'workspace', nameDesktop)]
          : [],
      ...scope
    }
  }

  if (view.groupBy === 'desktop') {
    const sections = hosts.flatMap((host): AgentListSection[] => {
      const rows = topLevel(host)
      // A stale header must not hide the selected host's empty state.
      if (rows.length === 0 && (host.live || view.executionHost)) {
        return []
      }
      return [
        {
          ...section(
            { key: host.hostId, hostId: host.hostId, rows },
            'desktop',
            'workspace',
            false
          ),
          ...(host.live ? {} : { lastSeen: { offline: host.offline, at: host.seenAt } })
        }
      ]
    })
    return { sections, ...scope }
  }

  if (view.groupBy === 'status') {
    const live = hosts.filter((host) => host.live).flatMap((host) => topLevel(host, true))
    const sections: AgentListSection[] = STATUS_SECTIONS.map((kind) =>
      section(
        { key: kind, rows: live.filter((row) => agentStatusGroup(row.dotState) === kind) },
        kind,
        'workspace',
        nameDesktop
      )
    ).filter((entry) => entry.rows.length > 0)
    // Last-seen rows claim no status, so they stay under their desktop.
    for (const host of hosts) {
      const rows = host.live ? [] : topLevel(host)
      if (rows.length > 0) {
        sections.push({
          ...section(
            { key: host.hostId, hostId: host.hostId, rows },
            'desktop',
            'workspace',
            false
          ),
          lastSeen: { offline: host.offline, at: host.seenAt }
        })
      }
    }
    return { sections, ...scope }
  }

  const rows = hosts.flatMap((host) => topLevel(host))
  const drafts =
    view.groupBy === 'workspace'
      ? groupRows(rows, (row) => ({
          // A relayed host's workspace can share the desktop's worktree id; the host keeps them apart.
          key: row.entry.executionHost
            ? `${row.hostId}:${row.entry.executionHost.id}:${row.entry.worktreeId}`
            : `${row.hostId}:${row.entry.worktreeId}`,
          title: row.entry.workspaceName,
          hostId: row.hostId
        }))
      : view.groupBy === 'project'
        ? groupRows(rows, (row) => ({
            key: `${row.hostId}:${row.entry.repo}`,
            title: row.entry.repo,
            hostId: row.hostId
          }))
        : groupRows(rows, (row) => {
            const label = formatAgentTypeLabel(row.entry.agent.agentType)
            return { key: label, title: label }
          })
  const kind = view.groupBy
  const sections = sortByUrgencyThenRecent(drafts).map((draft) =>
    kind === 'agent'
      ? section(draft, kind, 'workspace', nameDesktop)
      : section(draft, kind, kind === 'workspace' ? 'agent' : 'workspace', false)
  )
  return { sections, ...scope }
}

/** Every row the list holds, folded and unshown ones included, once each: what "Mark all read" and "Clear finished" act on. */
export function agentListRowsIn(sections: readonly AgentListSection[]): AgentListRow[] {
  const rows = new Map<string, AgentListRow>()
  for (const section of sections) {
    for (const row of everyRow(section.rows)) {
      rows.set(row.key, row)
    }
  }
  return [...rows.values()]
}
