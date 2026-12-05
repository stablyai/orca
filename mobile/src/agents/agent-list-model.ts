import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import { agentListEntryMatches } from './agent-list-row-text'
import {
  agentStatusGroup,
  asTopLevel,
  byStatusThenRecent,
  everyRow,
  hostAgents,
  listedAgentVerdict,
  newestFirst,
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
  workingOnly: boolean
}>

export const DEFAULT_AGENT_LIST_VIEW: AgentListView = {
  groupBy: 'status',
  showWorkers: true,
  unreadOnly: false,
  workingOnly: false
}

export type AgentListSectionKind = AgentStatusGroup | 'workspace' | 'project' | 'agent' | 'desktop'

export type AgentListSection = Readonly<{
  key: string
  kind: AgentListSectionKind
  /** The workspace, project or agent a data-named section is for. */
  title?: string
  hostId?: string
  rows: readonly AgentListRow[]
  /** Status grouping folds idle agents into one row at the end of the list. */
  idleRows?: readonly AgentListRow[]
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

// Groups with something that needs the user lead, then the most recently active.
function byUrgencyThenRecent(a: GroupDraft, b: GroupDraft): number {
  const urgent = (group: GroupDraft) => (group.rows.some(rowNeedsYou) ? 0 : 1)
  const latest = (group: GroupDraft) => Math.max(...group.rows.map((row) => row.timeAt))
  return urgent(a) - urgent(b) || latest(b) - latest(a)
}

const STATUS_SECTIONS: readonly Exclude<AgentStatusGroup, 'idle'>[] = [
  'needs-you',
  'failed',
  'working',
  'done'
]

export function buildAgentList(
  input: AgentListInput,
  options: Readonly<{ view: AgentListView; hostFilter: string | null; query: string }>
): { sections: AgentListSection[]; anyLive: boolean } {
  const { view } = options
  const hosts = input.hosts
    .filter((host) => options.hostFilter === null || host.id === options.hostFilter)
    .map((host) => hostAgents(input, host.id))
  // With no desktop read this session, an empty list says nothing about running agents.
  const anyLive = hosts.some((host) => host.live)
  const nameDesktop = input.hosts.length > 1 && options.hostFilter === null
  const query = options.query.trim().toLowerCase()

  // Unread is the desktop's verdict alone. Rows it gave none stay: hiding them would claim they
  // were read. A coordinator stays for its unread worker.
  // Working and Unread filters combine with OR: a row shows if it matches either (or both).
  const GRACE_PERIOD_MS = 5 * 60 * 1000 // 5 minutes
  // A row opened while unread keeps its place in the Unread filter until the timer expires.
  const inGrace = (key: string): boolean => {
    const readAt = input.readGrace?.[key]
    return readAt !== undefined && input.now - readAt < GRACE_PERIOD_MS
  }
  const isWorking = (row: AgentListRow): boolean => agentStatusGroup(row.dotState) === 'working'
  const isUnread = (row: AgentListRow): boolean =>
    inGrace(row.key) ||
    row.unread === true ||
    (row.unread === undefined && !listedAgentVerdict(row.entry.agent)) ||
    row.workers.some((worker) => worker.unread === true || inGrace(worker.key))
  // A filter keeps a matching worker reachable even when its coordinator doesn't match: the
  // coordinator stays as the worker's group, and the worker surfaces on its own once. Only a
  // filtered list surfaces workers; unfiltered, they stay nested under their coordinator.
  const filtered = view.unreadOnly || view.workingOnly
  const keepsMatchingWorker = (row: AgentListRow): boolean =>
    filtered && row.workers.some((worker) => shown(worker))
  const shown = (row: AgentListRow): boolean => {
    // No filters selected: show all.
    if (!view.unreadOnly && !view.workingOnly) {
      return true
    }
    // OR logic: show if matches either active filter.
    if (
      (view.workingOnly && isWorking(row)) ||
      (view.unreadOnly && isUnread(row)) ||
      keepsMatchingWorker(row)
    ) {
      return true
    }
    return false
  }
  // `flat`: each agent under its own status, as desktop's Status grouping lists them.
  const topLevel = (host: HostAgents, flat = false): AgentListRow[] => {
    if (query) {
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
    // A worker that needs the user can't hide inside a folded coordinator; a filtered-out
    // coordinator keeps its matching workers visible the same way. Unfiltered, workers stay
    // nested under their coordinator, as before.
    const surfaced = host.roots
      .flatMap((root) =>
        root.workers.filter((worker) => rowNeedsYou(worker) || (filtered && shown(worker)))
      )
      .map(asTopLevel)
    // A surfaced worker leaves its coordinator's nested copy behind, so it stays reachable once.
    const surfacedKeys = new Set(surfaced.map((row) => row.key))
    const roots = host.roots.filter(filtered ? shown : () => true).map((root) => {
      const workers = root.workers.filter((worker) => !surfacedKeys.has(worker.key))
      // A coordinator kept only as its worker's group holds no workers of its own.
      return filtered && workers.length === 0 ? { ...root, workers: [] } : { ...root, workers }
    })
    return [...roots, ...surfaced]
  }

  const section = (
    draft: GroupDraft,
    kind: AgentListSectionKind,
    footer: AgentListSection['footer'],
    names: boolean,
    order = newestFirst
  ): AgentListSection => ({
    ...draft,
    kind,
    rows: [...draft.rows].sort(order),
    footer,
    nameDesktop: names
  })

  if (view.groupBy === 'desktop') {
    const sections = hosts.flatMap((host): AgentListSection[] => {
      const rows = topLevel(host)
      // An offline desktop keeps its header, so its absence reads as offline rather than idle.
      if (rows.length === 0 && (host.live || query)) {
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
    return { sections, anyLive }
  }

  if (view.groupBy === 'status') {
    const live = hosts.filter((host) => host.live).flatMap((host) => topLevel(host, true))
    const sections: AgentListSection[] = STATUS_SECTIONS.map((kind) =>
      section(
        { key: kind, rows: live.filter((row) => agentStatusGroup(row.dotState) === kind) },
        kind,
        'workspace',
        nameDesktop,
        byStatusThenRecent
      )
    ).filter((entry) => entry.rows.length > 0)
    const idleRows = live.filter((row) => agentStatusGroup(row.dotState) === 'idle')
    if (idleRows.length > 0) {
      const folded = [...idleRows].sort(newestFirst)
      const last = sections.at(-1)
      if (last) {
        sections[sections.length - 1] = { ...last, idleRows: folded }
      } else {
        sections.push({
          ...section({ key: 'idle', rows: [] }, 'idle', 'workspace', nameDesktop),
          idleRows: folded
        })
      }
    }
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
    return { sections, anyLive }
  }

  const rows = hosts.flatMap((host) => topLevel(host))
  const drafts =
    view.groupBy === 'workspace'
      ? groupRows(rows, (row) => ({
          key: `${row.hostId}:${row.entry.worktreeId}`,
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
  const sections = drafts
    .sort(byUrgencyThenRecent)
    .map((draft) =>
      kind === 'agent'
        ? section(draft, kind, 'workspace', nameDesktop)
        : section(draft, kind, kind === 'workspace' ? 'agent' : 'workspace', false)
    )
  return { sections, anyLive }
}

/** Every row the list holds, folded ones included, once each: what "Mark all read" and "Clear finished" act on. */
export function agentListRowsIn(sections: readonly AgentListSection[]): AgentListRow[] {
  const rows = new Map<string, AgentListRow>()
  for (const section of sections) {
    for (const row of everyRow([...section.rows, ...(section.idleRows ?? [])])) {
      rows.set(row.key, row)
    }
  }
  return [...rows.values()]
}
