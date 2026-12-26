import type { StartPageState } from '@/store/slices/ui/start-page-state'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { agentListStatusNeedsYou } from '../../../../../../shared/agent-status/presentation/agent-list-status'
import type { UnifiedSidebarView } from '../../../../../../shared/settings/unified-sidebar-view'
import { activityThreadStatusId } from '../../../activity/threads/activity-thread-presentation'
import type { SidebarThread } from '../thread-record'
import {
  arrangeThreadListProjects,
  type ThreadListCatalog,
  type ThreadListContent,
  type ThreadListHeading
} from './thread-list-projects'
import { threadMark, worstThreadMark, type ThreadMark } from './thread-mark'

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
  | { kind: 'thread'; key: string; thread: SidebarThread; archived: boolean }
  | { kind: 'draft'; key: string; page: StartPageState }
  /** Opens the rest of a project's threads, or its workspaces that have none. */
  | { kind: 'more'; key: string; of: 'threads' | 'workspaces'; count: number; open: boolean }
  | { kind: 'workspace'; key: string; worktree: Worktree; current: boolean }

/** `depth` is its heading's. */
export type ThreadListRow = ThreadListHeader | (ThreadListLine & { depth: number })

// Opens on request, unlike a project, so its stored key means open.
export const ARCHIVED_GROUP_KEY = 'threads:archived'
/** The folds under which no heading hides a row. */
export const EVERY_HEADING_OPEN: ReadonlySet<string> = new Set([ARCHIVED_GROUP_KEY])

const MAX_THREADS = 6

export const workspaceRowKey = (worktree: Worktree) =>
  `workspace:${getWorktreeHostIdentity(worktree)}`

function sortThreads(
  threads: readonly SidebarThread[],
  sortBy: UnifiedSidebarView['threadSortBy']
): SidebarThread[] {
  const needsYou = new Map(
    threads.map((thread) => [thread, agentListStatusNeedsYou(activityThreadStatusId(thread))])
  )
  return threads.toSorted(
    (a, b) =>
      (sortBy === 'name' ? a.paneTitle.localeCompare(b.paneTitle) : 0) ||
      (sortBy === 'smart' ? Number(needsYou.get(b)) - Number(needsYou.get(a)) : 0) ||
      b.latestTimestamp - a.latestTimestamp
  )
}

/** The first six, and past them any thread with something to say and the one in front. */
function capThreads(
  threads: readonly SidebarThread[],
  frontKey: string | undefined
): readonly SidebarThread[] {
  const kept = new Set(
    threads.filter((thread) => thread.paneKey === frontKey || threadMark(thread))
  )
  for (const thread of threads) {
    if (kept.size >= MAX_THREADS) {
      break
    }
    kept.add(thread)
  }
  // Hiding a single row saves nothing over the line that says so.
  return threads.length - kept.size < 2 ? threads : threads.filter((thread) => kept.has(thread))
}

/** The workspace cards' projects and project groups, then threads without a project, then Archived. */
export function buildThreadListRows(
  args: ThreadListContent & {
    archived: readonly SidebarThread[]
    archivedLabel: string
    noProjectLabel: string
    view: Pick<UnifiedSidebarView, 'threadGroupBy' | 'threadSortBy' | 'emptyWorkspaces'>
    folded: ReadonlySet<string>
    /** Keys of the "more" rows the user opened. */
    opened: ReadonlySet<string>
    frontKey: string | undefined
    /** The workspace you are in, when it has no thread. */
    currentWorkspace: Worktree | undefined
    catalog: ThreadListCatalog
  }
): ThreadListRow[] {
  const rows: ThreadListRow[] = []
  const { view } = args
  const byProject = view.threadGroupBy === 'repo'
  let depth = 0
  const addLine = (line: ThreadListLine) => rows.push({ ...line, depth })
  const addThreads = (threads: readonly SidebarThread[], archived = false): void => {
    for (const thread of threads) {
      addLine({ kind: 'thread', key: thread.paneKey, thread, archived })
    }
  }
  const addDrafts = (drafts: readonly StartPageState[]): void => {
    for (const page of drafts) {
      addLine({ kind: 'draft', key: `draft:${page.id}`, page })
    }
  }
  const addWorkspaces = (groupKey: string, workspaces: readonly Worktree[]): void => {
    const addWorkspace = (worktree: Worktree, current: boolean) =>
      addLine({ kind: 'workspace', key: workspaceRowKey(worktree), worktree, current })
    const current = workspaces.find((worktree) => worktree === args.currentWorkspace)
    if (current) {
      addWorkspace(current, true)
    }
    // Every project has a main checkout; its heading already stands for it.
    const rest = view.emptyWorkspaces
      ? workspaces.filter(
          (worktree) => worktree !== current && !(byProject && worktree.isMainWorktree)
        )
      : []
    if (rest.length === 0) {
      return
    }
    const key = `${groupKey}:empty`
    const open = args.opened.has(key)
    addLine({ kind: 'more', key, of: 'workspaces', count: rest.length, open })
    if (open) {
      rest.forEach((worktree) => addWorkspace(worktree, false))
    }
  }
  const addHeader = (header: Omit<ThreadListHeader, 'kind'>): void => {
    depth = header.depth
    if (rows.length > 0) {
      addLine({ kind: 'gap', key: `${header.key}:gap` })
    }
    rows.push({ kind: 'header', ...header })
  }
  const addGroup = (
    heading: ThreadListHeading,
    { threads, drafts, workspaces }: ThreadListContent,
    under = threads
  ): boolean => {
    const folded = args.folded.has(heading.key)
    addHeader({ ...heading, folded, mark: folded ? worstThreadMark(under) : undefined })
    if (folded) {
      return false
    }
    addDrafts(drafts)
    const moreKey = `${heading.key}:more`
    const capped = capThreads(threads, args.frontKey)
    const open = args.opened.has(moreKey)
    addThreads(open ? threads : capped)
    const count = threads.length - capped.length
    if (count > 0) {
      addLine({ kind: 'more', key: moreKey, of: 'threads', count, open })
    }
    addWorkspaces(heading.key, workspaces)
    return true
  }

  const threads = sortThreads(args.threads, view.threadSortBy)
  if (!byProject) {
    addDrafts(args.drafts)
    addThreads(threads)
    addWorkspaces('threads:none', args.workspaces)
  } else {
    const content = { threads, drafts: args.drafts, workspaces: args.workspaces }
    const { unlistedDrafts, noProject, walk } = arrangeThreadListProjects(content, args.catalog)
    addDrafts(unlistedDrafts)
    walk(addGroup)
    const { workspaces } = noProject
    if (
      noProject.threads.length > 0 ||
      noProject.drafts.length > 0 ||
      (view.emptyWorkspaces && workspaces.length > 0) ||
      workspaces.some((worktree) => worktree === args.currentWorkspace)
    ) {
      addGroup({ key: 'threads:no-project', label: args.noProjectLabel, depth: 0 }, noProject)
    }
  }
  if (args.archived.length > 0) {
    const folded = !args.folded.has(ARCHIVED_GROUP_KEY)
    const count = args.archived.length
    addHeader({ key: ARCHIVED_GROUP_KEY, label: args.archivedLabel, depth: 0, folded, count })
    if (!folded) {
      addThreads(sortThreads(args.archived, 'recent'), true)
    }
  }
  return rows
}
