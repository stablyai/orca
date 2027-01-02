import { Pin } from 'lucide-react'
import { groupedBy } from '#shared/collections/grouped-by'
import type { PendingCreationRef } from '#shared/sidebar-list/row-types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { ScopedSnoozes } from '../snooze/closed-snoozes'
import type { SidebarThread } from '../thread-record'
import type {
  arrangeThreadListProjects,
  ThreadListContent,
  ThreadListHeading
} from './thread-list-projects'
import type { ThreadListLanes } from './use-thread-list-lanes'
import { sortThreads, threadDoneAt, type ThreadRecords } from './thread-sort'
import { threadMark, worstThreadMark, type ThreadMark } from './thread-mark'
import { splitPinnedThreads } from './thread-list-filter'

export type ThreadListHeader = ThreadListHeading & {
  kind: 'header'
  folded: boolean
  /** What a folded heading hides. */
  mark?: ThreadMark
  count?: number
}

type ThreadListLine =
  /** The space above a heading, apart from it so a pinned heading sits flush. */
  | { kind: 'gap'; key: string }
  | {
      kind: 'thread'
      key: string
      thread: SidebarThread
      archived: boolean
      snoozed: boolean
      pinned?: boolean
    }
  | { kind: 'more'; key: string; open: boolean }
  | { kind: 'workspace'; key: string; worktree: Worktree }
  | ({ kind: 'pending'; key: string } & PendingCreationRef)

/** `depth` is its heading's. */
export type ThreadListRow = ThreadListHeader | (ThreadListLine & { depth: number })

export type ThreadListRowsBuilder = ((
  folded: ReadonlySet<string>,
  options?: { uncapped?: boolean }
) => ThreadListRow[]) & {
  opened?: ReadonlySet<string>
  openMore?: (key: string) => void
}

export function createThreadListRowsBuilder(
  build: (folded: ReadonlySet<string>, options?: { uncapped?: boolean }) => ThreadListRow[],
  opened: ReadonlySet<string>,
  openMore: (key: string) => void
): ThreadListRowsBuilder {
  return Object.assign(build, { opened, openMore })
}

// Opens on request, unlike a project, so its stored key means open.
export const PINNED_GROUP_KEY = 'threads:pinned'
export const ARCHIVED_GROUP_KEY = 'threads:archived'
export const SNOOZED_GROUP_KEY = 'threads:snoozed'
/** Starts folded as well: threads at work need nothing from the user yet. */
export const WORKING_LANE_KEY = 'threads:agent:working-shown'
/** The headings that stand apart from the list. */
export const isSectionKey = (key: string): boolean =>
  key === ARCHIVED_GROUP_KEY || key === SNOOZED_GROUP_KEY
/** Threads without a project have no heading to name their "more" row after. */
export const NO_PROJECT_MORE_KEY = 'threads:no-project:more'
/** The folds under which no heading hides a row. */
export const PROJECTS_OPEN: ReadonlySet<string> = new Set([WORKING_LANE_KEY])
export const EVERY_HEADING_OPEN: ReadonlySet<string> = new Set([
  ...PROJECTS_OPEN,
  ARCHIVED_GROUP_KEY,
  SNOOZED_GROUP_KEY
])

const MAX_THREADS = 6

export const workspaceRowKey = (worktree: Worktree) =>
  `workspace:${getWorktreeHostIdentity(worktree)}`

/** Whether the heading stands for another copy of the workspace's project, such as one on C:. */
export const isUnderAnotherCopy = (
  heading: Pick<ThreadListHeading, 'repo'> | undefined,
  { repoId }: Worktree
): boolean => heading?.repo !== undefined && heading.repo.id !== repoId

/** The first six, and past them any thread with something to say and the one in front. */
function capThreads(
  threads: readonly SidebarThread[],
  frontKey: string | undefined,
  records: ThreadRecords | undefined
): readonly SidebarThread[] {
  if (threads.length <= MAX_THREADS + 1) {
    return threads
  }
  const kept = threads.filter(
    (thread, index) =>
      index < MAX_THREADS ||
      thread.paneKey === frontKey ||
      threadMark(thread) ||
      records?.get(thread.paneKey)?.wokeAt !== undefined
  )
  // Hiding a single row saves nothing over the line that says so.
  return threads.length - kept.length < 2 ? threads : kept
}

/** Snoozed and then Done come last, and are drawn apart from the list. */
export function splitSectionRows(rows: ThreadListRow[]): {
  listed: ThreadListRow[]
  snoozed: ThreadListRow[]
  done: ThreadListRow[]
} {
  const first = rows.findIndex((row) => isSectionKey(row.key))
  if (first === -1) {
    return { listed: rows, snoozed: [], done: [] }
  }
  let done = first
  if (rows[first].key === SNOOZED_GROUP_KEY) {
    done++
    while (done < rows.length && rows[done].key !== ARCHIVED_GROUP_KEY) {
      done++
    }
  }
  return {
    listed: rows.slice(0, first),
    snoozed: rows.slice(first, done),
    done: rows.slice(done)
  }
}

/** Ungrouped threads precede projects. Snoozed and Done follow the active list in every view. */
export function buildThreadListRows(
  args: ThreadListContent & {
    archived: readonly SidebarThread[]
    /** Soonest to wake first. */
    snoozed: ScopedSnoozes
    records: ThreadRecords
    archivedLabel: string
    snoozedLabel: string
    pinnedKeys?: ReadonlySet<string>
    pinnedLabel?: string
    hideWorkspaces?: boolean
    groupBy: UnifiedSidebarView['threadGroupBy']
    /** Set while the threads sit under a status or pull request lane. */
    lanes: ThreadListLanes | null
    folded: ReadonlySet<string>
    /** Keys of the "more" rows the user opened. */
    opened: ReadonlySet<string>
    /** Ignore `capThreads` so reveal can locate rows behind "Show more". */
    uncapped?: boolean
    frontKey: string | undefined
    /** Of the workspaces without a thread, those that get a row of their own. */
    shownWorkspaces: ReadonlySet<Worktree>
    /** Offline WSL workspaces that get a row where another copy of their project has the heading. */
    offlineCopies: readonly Worktree[]
    present?: (row: SidebarThread) => SidebarThread
    live: ReadonlyMap<string, SidebarThread>
    arranged: ReturnType<typeof arrangeThreadListProjects> | null
  }
): ThreadListRow[] {
  const rows: ThreadListRow[] = []
  const { lanes, records } = args
  const wakes = records.hasWoke === false ? undefined : records
  const current = (row: SidebarThread) => {
    const listed = args.live.get(row.paneKey) ?? row
    return args.present ? args.present(listed) : listed
  }
  let depth = 0
  const addLine = (line: ThreadListLine) => rows.push({ ...line, depth })
  const addThreads = (
    threads: readonly SidebarThread[],
    { archived = false, snoozed = false, pinned = false } = {}
  ): void => {
    for (const thread of threads) {
      addLine({
        kind: 'thread',
        key: thread.paneKey,
        thread,
        archived,
        snoozed,
        ...(pinned ? { pinned: true } : {})
      })
    }
  }
  const addPending = (creations: readonly PendingCreationRef[] = []): void => {
    for (const creation of creations) {
      addLine({ kind: 'pending', key: `pending:${creation.creationId}`, ...creation })
    }
  }
  const addWorkspaces = (workspaces: readonly Worktree[], heading?: ThreadListHeading): void => {
    if (args.hideWorkspaces) {
      return
    }
    for (const worktree of workspaces) {
      if (
        args.shownWorkspaces.has(worktree) ||
        (isUnderAnotherCopy(heading, worktree) && args.offlineCopies.includes(worktree))
      ) {
        addLine({ kind: 'workspace', key: workspaceRowKey(worktree), worktree })
      }
    }
  }
  const addHeader = (header: Omit<ThreadListHeader, 'kind'>): void => {
    depth = header.depth
    if (rows.length > 0) {
      addLine({ kind: 'gap', key: `${header.key}:gap` })
    }
    rows.push({ kind: 'header', ...header })
  }
  const addCappedThreads = (ordered: readonly SidebarThread[], moreKey: string): void => {
    const threads = ordered.map(current)
    const capped = capThreads(threads, args.frontKey, wakes)
    const open = Boolean(args.uncapped) || args.opened.has(moreKey)
    addThreads(open ? threads : capped)
    if (threads.length > capped.length) {
      addLine({ kind: 'more', key: moreKey, open })
    }
  }
  const addGroup = (
    heading: ThreadListHeading,
    { threads: ordered, workspaces, pending }: ThreadListContent,
    under = ordered
  ): boolean => {
    const folded = args.folded.has(heading.key) !== PROJECTS_OPEN.has(heading.key)
    addHeader({
      ...heading,
      folded,
      count: args.groupBy === 'agent-status' ? ordered.length + workspaces.length : undefined,
      mark: folded && !heading.agentStatus ? worstThreadMark(under.map(current), wakes) : undefined
    })
    if (folded) {
      return false
    }
    addPending(pending)
    addCappedThreads(ordered, `${heading.key}:more`)
    addWorkspaces(workspaces, heading)
    return true
  }

  const { pinned, rest: threads } = splitPinnedThreads(args.threads, args.pinnedKeys, records)
  if (!args.arranged) {
    addPending(args.pending)
  }
  if (pinned.length > 0 && args.pinnedLabel) {
    const folded = args.folded.has(PINNED_GROUP_KEY)
    addHeader({
      key: PINNED_GROUP_KEY,
      label: args.pinnedLabel,
      depth: 0,
      folded,
      count: pinned.length,
      visual: { icon: Pin, tone: 'text-muted-foreground' },
      mark: folded ? worstThreadMark(pinned.map(current), wakes) : undefined
    })
    if (!folded) {
      addThreads(pinned.map(current), { pinned: true })
    }
  }
  if (lanes) {
    const threadsByLane = groupedBy(threads, (thread) =>
      lanes.keyOf(thread.worktree, current(thread))
    )
    const workspacesByLane = groupedBy(
      args.hideWorkspaces ? [] : [...args.shownWorkspaces],
      (worktree) => lanes.keyOf(worktree)
    )
    for (const heading of lanes.headings) {
      const own = threadsByLane.get(heading.key) ?? []
      const workspaces = workspacesByLane.get(heading.key) ?? []
      if (own.length > 0 || workspaces.length > 0) {
        addGroup(heading, { threads: own, workspaces })
      }
    }
  } else if (!args.arranged) {
    addThreads(threads.map(current))
    addWorkspaces(args.workspaces)
  } else {
    const { noProject, walk } = args.arranged
    const pinnedSet = new Set(pinned.map((thread) => thread.paneKey))
    const keepUnpinned = (list: readonly SidebarThread[]) =>
      pinnedSet.size === 0 ? list : list.filter((thread) => !pinnedSet.has(thread.paneKey))
    addCappedThreads(keepUnpinned(noProject.threads), NO_PROJECT_MORE_KEY)
    addWorkspaces(noProject.workspaces)
    walk((heading, content, under) =>
      addGroup(heading, { ...content, threads: keepUnpinned(content.threads) }, keepUnpinned(under))
    )
  }
  /** Whether its threads show. */
  const addSection = (key: string, label: string, { length: count }: { length: number }) => {
    if (count === 0) {
      return false
    }
    const folded = !args.folded.has(key)
    depth = 0
    rows.push({ kind: 'header', key, label, depth, folded, count })
    return !folded
  }
  if (addSection(SNOOZED_GROUP_KEY, args.snoozedLabel, args.snoozed)) {
    addThreads(args.snoozed.rows(), { snoozed: true })
  }
  if (addSection(ARCHIVED_GROUP_KEY, args.archivedLabel, args.archived)) {
    addThreads(sortThreads(args.archived, threadDoneAt(records)), { archived: true })
  }
  return rows
}
