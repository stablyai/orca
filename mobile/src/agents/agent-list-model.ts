import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import { foldSearchText } from '../../../src/shared/locale-lowercase-index'
import { toComposedSearchQuery } from '../../../src/shared/quick-open/quick-open-path-search'
import { splitWorktreeId } from '../../../src/shared/worktree/id'
import { agentListEntryMatches } from './agent-list-row-text'
import {
  agentStatusGroup,
  asTopLevel,
  byStatusThenRecent,
  compareText,
  everyRow,
  hostAgents,
  listedAgentVerdict,
  rowNeedsYou,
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
  groupBy: AgentListGroupBy
  showWorkers: boolean
  unreadOnly: boolean
}>

export const DEFAULT_AGENT_LIST_VIEW: AgentListView = {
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

// A relayed host's workspace can share the desktop's worktree id; the host keeps them apart.
export function agentRowWorkspaceKey({ hostId, entry }: AgentListRow): string {
  return entry.executionHost
    ? `${hostId}:${entry.executionHost.id}:${entry.worktreeId}`
    : `${hostId}:${entry.worktreeId}`
}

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

// Two projects can share a name; a folder workspace's id names no project, so its group's name stands in.
function agentRowProjectKey({ hostId, entry }: AgentListRow): string {
  return `${hostId}:${splitWorktreeId(entry.worktreeId)?.repoId ?? entry.repo}`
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

// Workers are in tree order. A hidden parent must not leave its children under the previous sibling.
function filterWorkers(row: AgentListRow, shown: (worker: AgentListRow) => boolean): AgentListRow {
  if (!row.workers.length) {
    return row
  }
  const visibleDepth = [0]
  const workers: AgentListRow[] = []
  for (const worker of row.workers) {
    const parentDepth = visibleDepth[worker.depth - 1] ?? 0
    const keep = shown(worker)
    const depth = keep ? parentDepth + 1 : parentDepth
    visibleDepth[worker.depth] = depth
    if (keep) {
      workers.push(depth === worker.depth ? worker : { ...worker, depth })
    }
  }
  return { ...row, workers }
}

export function buildAgentList(
  input: AgentListInput,
  options: Readonly<{ view: AgentListView; hostFilter: string | null; query: string }>
): {
  sections: AgentListSection[]
  anyLive: boolean
  /** The rows come from more than one computer, so they name theirs. */
  nameDesktop: boolean
} {
  const { view } = options
  const hosts = input.hosts
    .filter((host) => options.hostFilter === null || host.id === options.hostFilter)
    .map((host) => hostAgents(input, host.id))
  // With no desktop read this session, an empty list says nothing about running agents.
  const anyLive = hosts.some((host) => host.live)
  // Paired isn't enough: with one computer's agents listed, its name on every row says nothing.
  const nameDesktop = hosts.filter((host) => host.roots.length > 0).length > 1
  const query = toComposedSearchQuery(foldSearchText(options.query.trim()))

  // Unread is the desktop's verdict, or a relayed host's own. Rows with neither stay: hiding them
  // would claim they were read. A coordinator stays for its unread worker.
  const isUnread = (row: AgentListRow) => row.unread === true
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
    const rows = [...host.roots, ...surfaced]
    if (!view.unreadOnly) {
      return rows
    }
    return rows.filter(shown).map((row) => filterWorkers(row, shown))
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
      anyLive,
      nameDesktop
    }
  }

  if (view.groupBy === 'desktop') {
    const sections = hosts.flatMap((host): AgentListSection[] => {
      const rows = topLevel(host)
      // An offline desktop keeps its header, so its absence reads as offline rather than idle.
      if (rows.length === 0 && host.live) {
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
    return { sections, anyLive, nameDesktop }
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
    return { sections, anyLive, nameDesktop }
  }

  const rows = hosts.flatMap((host) => topLevel(host))
  const drafts =
    view.groupBy === 'workspace'
      ? groupRows(rows, (row) => ({
          key: agentRowWorkspaceKey(row),
          title: row.entry.workspaceName,
          hostId: row.hostId
        }))
      : view.groupBy === 'project'
        ? groupRows(rows, (row) => ({
            key: agentRowProjectKey(row),
            title: row.entry.repo,
            hostId: row.hostId
          }))
        : groupRows(rows, (row) => {
            const label = formatAgentTypeLabel(row.entry.agent.agentType)
            return { key: label, title: label }
          })
  const kind = view.groupBy
  // Same-named workspace groups need the project in the heading, not every chat row.
  const workspaceProjects = new Map<string, Set<string>>()
  if (kind === 'workspace') {
    for (const draft of drafts) {
      const name = draft.title?.trim().toLowerCase() ?? ''
      const project = draft.rows[0]?.entry.repo.trim() ?? ''
      const projects = workspaceProjects.get(name) ?? new Set<string>()
      projects.add(project)
      workspaceProjects.set(name, projects)
    }
  }
  const sections = sortByUrgencyThenRecent(drafts).map((draft) => {
    if (kind === 'workspace' && draft.title) {
      const name = draft.title.trim().toLowerCase()
      const project = draft.rows[0]?.entry.repo.trim() ?? ''
      if (
        (workspaceProjects.get(name)?.size ?? 0) > 1 &&
        project &&
        name !== project.toLowerCase()
      ) {
        return section({ ...draft, title: `${draft.title} · ${project}` }, kind, 'agent', false)
      }
    }
    return kind === 'agent'
      ? section(draft, kind, 'workspace', nameDesktop)
      : section(draft, kind, kind === 'workspace' ? 'agent' : 'workspace', false)
  })
  return { sections, anyLive, nameDesktop }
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
