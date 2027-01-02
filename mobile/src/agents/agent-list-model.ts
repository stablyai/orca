import { mobileAgentHostKey } from './mobile-agent-host-context'
import { formatMobileAgentTypeLabel } from './mobile-tui-agents'
import { toSearchWords } from '../../../src/shared/quick-open/quick-open-path-search'
import { splitWorktreeId } from '../../../src/shared/worktree/id'
import type { ThreadPlace } from './threads/row-thread'
import { agentListEntryMatches } from './agent-list-row-text'
import {
  agentListRowKey,
  agentStatusGroup,
  asTopLevel,
  byLaneThenLastMessage,
  byNeedsYouThenLastMessage,
  byReturnOrLastMessage,
  byStatusThenRecent,
  compareText,
  everyRow,
  hostAgents,
  listedAgentVerdict,
  byThreadPlace,
  rowNeedsYou,
  type AgentListInput,
  type AgentListRow,
  type AgentStatusGroup,
  type HostAgents
} from './agent-list-rows'

export const AGENT_LIST_GROUP_BY_CHOICES = [
  'none',
  'project',
  'workspace',
  'status',
  'pull-request',
  'agent',
  'desktop'
] as const

export type AgentListGroupBy = (typeof AGENT_LIST_GROUP_BY_CHOICES)[number]

/** `server`: the host its computer relays it from. */
export type AgentListProject = Readonly<{
  key: string
  name: string
  hostId?: string
  server?: string
}>

export type AgentListView = Readonly<{
  groupBy: AgentListGroupBy
  /** The projects shown; empty shows all. */
  projects: readonly AgentListProject[]
  showWorkers: boolean
  unreadOnly: boolean
  /** Shows threads whose tab is closed on desktop (defaults off, matching desktop). */
  showClosed: boolean
}>

export const DEFAULT_AGENT_LIST_VIEW: AgentListView = {
  groupBy: 'none',
  projects: [],
  showWorkers: true,
  unreadOnly: false,
  showClosed: false
}

export type AgentListSectionKind =
  | AgentStatusGroup
  | 'recent'
  | 'pull-request'
  | 'workspace'
  | 'project'
  | 'agent'
  | 'desktop'
  | 'search'
  | 'snoozed'
  | 'thread-done'

export type AgentListSection = Readonly<{
  key: string
  kind: AgentListSectionKind
  /** The workspace, project or agent a data-named section is for; a pull request lane's state. */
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

// Two projects can share a name, and on two servers an id; a folder workspace's id names none, so its name stands in.
function agentRowProjectKey({ hostId, entry }: AgentListRow): string {
  const repoId = splitWorktreeId(entry.worktreeId)?.repoId
  const server = entry.executionHost?.id ?? (repoId ? undefined : '')
  return [hostId, ...(server === undefined ? [] : [server]), repoId ?? entry.repo].join(':')
}

// Groups with something that needs the user lead, then the last one written to; ties by computer, then key.
function sortByUrgencyThenRecent(drafts: readonly GroupDraft[]): GroupDraft[] {
  return drafts
    .map((group) => ({
      group,
      urgent: group.rows.some(rowNeedsYou) ? 0 : 1,
      latest: group.rows.reduce((latest, row) => Math.max(latest, row.placedAt), -Infinity)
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

export const NO_PULL_REQUEST = 'none'
const PULL_REQUEST_LANES = ['open', 'draft', 'merged', 'closed', NO_PULL_REQUEST] as const

/** A number whose state the computer hasn't read sits with the open ones: it may still need work. */
function pullRequestLane({ entry }: AgentListRow): (typeof PULL_REQUEST_LANES)[number] {
  const state = entry.pullRequest ? entry.pullRequest.state.toLowerCase() : NO_PULL_REQUEST
  return PULL_REQUEST_LANES.find((lane) => lane === state) ?? 'open'
}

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

/** With workers off, as desktop: a live worker, or one without a verdict that needs the user. */
function listsAlone(row: AgentListRow): boolean {
  // Detached or woken restored-lineage threads keep their own place even if desktop folds them.
  if (row.thread && (row.depth === 0 || row.thread.state === 'woke')) {
    return true
  }
  const verdict = listedAgentVerdict(row.entry.agent)
  // One under a cleared coordinator, whose computer lists it on its own.
  if (verdict && row.depth > 0 && !verdict.childOf) {
    return ['needs-you', 'working'].includes(agentStatusGroup(verdict.status))
  }
  return verdict ? !verdict.foldedChild : row.depth === 0 || rowNeedsYou(row)
}

/** A computer's agents, and the threads only this list shows beside them. */
function hostThreads(input: AgentListInput, hostId: string): HostAgents {
  const agents = hostAgents(input, hostId)
  if (agents.threadsOnly.length === 0) {
    return agents
  }
  // One cleared from Activity still heads its workers here, which its computer then lists on their own.
  const heads = new Map(agents.threadsOnly.map((row) => [row.key, row.place]))
  const workers = new Map<string, AgentListRow[]>()
  const roots = agents.roots.filter((row) => {
    const { agent, executionHost } = row.entry
    const parent = (!agent.restoredParent && agent.parentPaneKey) || ''
    const head = agentListRowKey(hostId, parent, executionHost?.id)
    const place = heads.get(head)
    const own = everyRow([row])
    // Put aside with it, one that waits on the user would be hidden.
    if (!parent || !place || (place !== 'open' && own.some(rowNeedsYou))) {
      return true
    }
    workers.set(head, [...(workers.get(head) ?? []), ...own])
    return false
  })
  const threadsOnly = agents.threadsOnly.map((row) => {
    const own = workers.get(row.key)
    return own ? { ...row, workers: own.map((worker) => underHead(worker, row.place)) } : row
  })
  return { ...agents, roots: [...roots, ...threadsOnly] }
}

const underHead = (worker: AgentListRow, place: ThreadPlace): AgentListRow => ({
  ...worker,
  depth: worker.depth + 1,
  place,
  workers: []
})

/** Every project the listed computers' agents are in, by name. */
export function agentListProjects(
  input: AgentListInput,
  hostFilter: string | null,
  showClosed = false
): AgentListProject[] {
  const projects = new Map<string, AgentListProject>()
  for (const { id } of input.hosts) {
    if (hostFilter !== null && id !== hostFilter) {
      continue
    }
    for (const row of everyRow(hostThreads(input, id).roots)) {
      if (!showClosed && row.thread?.state === 'closed') {
        continue
      }
      const key = agentRowProjectKey(row)
      const server = row.entry.executionHost?.label
      projects.set(key, { key, name: row.entry.repo, hostId: id, server })
    }
  }
  return [...projects.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || compareText(a.key, b.key)
  )
}

/** Snoozed and Done close every view: what the user put aside, whatever the list is grouped by. */
export const isThreadPlaceSection = ({ kind }: Pick<AgentListSection, 'kind'>): boolean =>
  kind === 'snoozed' || kind === 'thread-done'

const withPlace = (host: HostAgents, place: ThreadPlace): AgentListRow[] =>
  host.roots.filter((row) => row.place === place)

/** Snoozed, then Done, for those that hold a thread. */
function asideSections(
  hosts: readonly HostAgents[],
  view: AgentListView,
  shown: (row: AgentListRow) => boolean,
  nameDesktop: boolean
): AgentListSection[] {
  const section = (kind: 'snoozed' | 'thread-done', place: ThreadPlace): AgentListSection => ({
    key: kind,
    kind,
    rows: hosts
      .flatMap((host) => withPlace(host, place))
      .flatMap((root) =>
        !view.showWorkers
          ? everyRow([root]).filter(listsAlone).map(asTopLevel).filter(shown)
          : shown(root)
            ? [filterWorkers(root, shown)]
            : root.workers.filter(shown).map(asTopLevel)
      )
      .sort(byThreadPlace),
    footer: 'workspace',
    nameDesktop
  })
  return [section('snoozed', 'snoozed'), section('thread-done', 'done')].filter(
    ({ rows }) => rows.length > 0
  )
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
  const picked = new Set(view.projects.map((project) => project.key))
  const inProject = (row: AgentListRow) => picked.size === 0 || picked.has(agentRowProjectKey(row))
  const hosts = input.hosts
    .filter((host) => options.hostFilter === null || host.id === options.hostFilter)
    .map((host) => hostThreads(input, host.id))
  // With no desktop read this session, an empty list says nothing about running agents.
  const anyLive = hosts.some((host) => host.live)
  const visibleOpen = (row: AgentListRow) => view.showClosed || row.thread?.state !== 'closed'
  // Paired isn't enough: with one computer's agents listed, its name on every row says nothing.
  const listsAny = (root: AgentListRow) =>
    (visibleOpen(root) && inProject(root)) ||
    root.workers.some((w) => visibleOpen(w) && inProject(w))
  const nameDesktop = hosts.filter((host) => host.roots.some(listsAny)).length > 1
  const words = toSearchWords(options.query)

  // Unread is the desktop's verdict, or a relayed host's own. Rows with neither stay: hiding them
  // would claim they were read. A coordinator stays for its unread worker.
  const isUnread = (row: AgentListRow) => row.unread === true || row.thread?.state === 'woke'
  const shown = (row: AgentListRow) =>
    visibleOpen(row) &&
    inProject(row) &&
    (!view.unreadOnly ||
      isUnread(row) ||
      (row.unread === undefined && !row.entry.agent.activity && !row.thread?.closed) ||
      row.workers.some((worker) => visibleOpen(worker) && inProject(worker) && isUnread(worker)))
  // `flat`: each agent under its own status, as desktop's Status grouping lists them.
  const topLevel = (listed: HostAgents, flat = false): AgentListRow[] => {
    // Search finds a thread wherever it was put; the other views list those aside at the end.
    const openRoots = (words.length > 0 ? listed.roots : withPlace(listed, 'open')).filter(
      visibleOpen
    )
    const host = { ...listed, roots: openRoots }
    if (words.length > 0) {
      // A match is shown on its own; its coordinator may not match.
      return everyRow(host.roots)
        .filter((row) =>
          agentListEntryMatches(
            row.entry,
            words,
            mobileAgentHostKey(row.hostId, row.entry.executionHost?.id)
          )
        )
        .map(asTopLevel)
        .filter(shown)
    }
    if (!view.showWorkers) {
      return everyRow(host.roots).filter(listsAlone).map(asTopLevel).filter(shown)
    }
    // Unread only names each unread worker, since None's rows don't say why a read coordinator is there.
    if (flat || (view.groupBy === 'none' && view.unreadOnly)) {
      return everyRow(host.roots).map(asTopLevel).filter(shown)
    }
    // A worker can run in another project than its coordinator, so each is held to its own.
    const roots =
      picked.size === 0
        ? host.roots
        : host.roots.flatMap((root) =>
            inProject(root)
              ? [filterWorkers(root, inProject)]
              : root.workers.filter(inProject).map(asTopLevel)
          )
    // Waiting, woken, or unheaded failed workers cannot stay hidden inside a folded coordinator.
    const surfaces = (row: AgentListRow) =>
      rowNeedsYou(row) ||
      row.thread?.state === 'woke' ||
      (view.groupBy === 'none' && agentStatusGroup(row.dotState) === 'failed')
    const surfaced = roots.flatMap((root) => root.workers.filter(surfaces).map(asTopLevel))
    const rows = [...roots, ...surfaced]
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
    rows: [...draft.rows].sort(
      kind === 'search'
        ? byStatusThenRecent
        : view.groupBy === 'status'
          ? byLaneThenLastMessage
          : view.groupBy === 'none'
            ? byReturnOrLastMessage
            : byNeedsYouThenLastMessage
    ),
    footer,
    nameDesktop: names
  })

  // Search is one flat list in row order whatever the grouping; last-seen rows rank as idle, so sort last.
  if (words.length > 0) {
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

  const list = (sections: AgentListSection[]) => ({
    sections: [...sections, ...asideSections(hosts, view, shown, nameDesktop)],
    anyLive,
    nameDesktop
  })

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
    return list(sections)
  }

  // Last-seen rows claim no status, so they stay under their desktop.
  const lastSeenSections = () =>
    hosts.flatMap((host): AgentListSection[] => {
      const rows = host.live ? [] : topLevel(host)
      return rows.length === 0
        ? []
        : [
            {
              ...section(
                { key: host.hostId, hostId: host.hostId, rows },
                'desktop',
                'workspace',
                false
              ),
              lastSeen: { offline: host.offline, at: host.seenAt }
            }
          ]
    })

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
    return list([...sections, ...lastSeenSections()])
  }

  if (view.groupBy === 'none') {
    const live = hosts.filter((host) => host.live).flatMap((host) => topLevel(host))
    const needsYou = live.filter(rowNeedsYou)
    const recent = live.filter((row) => !rowNeedsYou(row))
    const sections = [
      section({ key: 'needs-you', rows: needsYou }, 'needs-you', 'workspace', nameDesktop),
      section({ key: 'recent', rows: recent }, 'recent', 'workspace', nameDesktop)
    ].filter((entry) => entry.rows.length > 0)
    return list([...sections, ...lastSeenSections()])
  }

  const rows = hosts.flatMap((host) => topLevel(host))
  if (view.groupBy === 'pull-request') {
    const sections = PULL_REQUEST_LANES.map((lane) =>
      section(
        { key: lane, title: lane, rows: rows.filter((row) => pullRequestLane(row) === lane) },
        'pull-request',
        'workspace',
        nameDesktop
      )
    ).filter((entry) => entry.rows.length > 0)
    return list(sections)
  }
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
            const label = formatMobileAgentTypeLabel(
              row.entry.agent.agentType,
              mobileAgentHostKey(row.hostId, row.entry.executionHost?.id)
            )
            return { key: label, title: label }
          })
  const kind = view.groupBy
  const sections = sortByUrgencyThenRecent(drafts).map((draft) =>
    kind === 'agent'
      ? section(draft, kind, 'workspace', nameDesktop)
      : section(draft, kind, kind === 'workspace' ? 'agent' : 'workspace', false)
  )
  return list(sections)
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
