import { useCallback, useEffect, useState } from 'react'
import { revealRepoInProjectFilter } from '@/lib/workspace/sidebar-visibility/project-filter-reveal'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type {
  PendingSidebarRowReveal,
  PendingSidebarWorktreeReveal
} from '@/store/slices/ui/ui-slice-contract-core'
import {
  useAllWorktrees,
  useWorktreeMap
} from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { isProjectSectionGroupKey } from '#shared/sidebar-list/sections/group-keys'
import type { Worktree } from '#shared/worktree/types'
import { revealHostInHostFilter } from '../../worktree-list/controls/host-filter-reveal'
import {
  isPendingBotsReveal,
  isPendingRevealOwnedOutsideProjects
} from '../../worktree-list/navigation/pending-reveal-inputs'
import {
  staysInFoldedSection,
  unfoldProjectsSectionForReveal
} from '../../worktree-list/navigation/reveal-ancestors'
import { selectProjectsListed } from '../../sidebar-section-visibility'
import { selectSidebarProjectsShown } from '../../worktree-list/navigation/sidebar-keyboard-cycle-state'
import { useSidebarRevealHighlight } from '../../worktree-list/navigation/use-reveal-highlight'
import { useSidebarRevealRequests } from '../../worktree-list/navigation/use-reveal-requests'
import { revealElementInScrollContainer } from '../../worktree-list/navigation/worktree-sidebar-reveal'
import {
  PROJECTS_OPEN,
  EVERY_HEADING_OPEN,
  NO_PROJECT_MORE_KEY,
  type ThreadListRow,
  type ThreadListRowsBuilder
} from './unified-thread-rows'
import type { SidebarThread } from '../thread-record'
import type { useListedThreads } from './use-listed-threads'

type Request = PendingSidebarWorktreeReveal | PendingSidebarRowReveal

const NO_ROWS: [] = []
const SETTLING_FRAMES = 12

function rowWorktree(row: ThreadListRow): Worktree | undefined {
  return row.kind === 'thread'
    ? row.thread.worktree
    : row.kind === 'workspace'
      ? row.worktree
      : undefined
}

/** The thread in front, else the first row of the workspace; or the heading a project search names. */
function findRow(
  rows: readonly ThreadListRow[],
  request: Request,
  frontKey: string | undefined,
  repoOf: ReturnType<typeof useListedThreads>['repoOf']
): number {
  if (!('worktreeId' in request)) {
    return rows.findIndex((row) => row.key === `threads:${request.rowKey}`)
  }
  const inWorkspace = (row: ThreadListRow): boolean => {
    const worktree = rowWorktree(row)
    const { executionHostId } = request
    return (
      worktree?.id === request.worktreeId &&
      (!executionHostId ||
        getWorktreeExecutionHostId(worktree, repoOf(worktree)) === executionHostId)
    )
  }
  const front = rows.findIndex((row) => row.key === frontKey && inWorkspace(row))
  return front === -1 ? rows.findIndex(inWorkspace) : front
}

function headingsAbove(rows: readonly ThreadListRow[], index: number): string[] {
  const { kind, depth } = rows[index]
  const keys: string[] = []
  let below = kind === 'header' ? depth : depth + 1
  for (let i = index - 1; i >= 0 && below > 0; i -= 1) {
    const row = rows[i]
    if (row.kind === 'header' && row.depth < below) {
      keys.push(row.key)
      below = row.depth
    }
  }
  return keys
}

/** Whether the thread in front is under Snoozed or Done, in the workspace asked for. */
function isFrontSetAside(
  sections: readonly (readonly SidebarThread[])[],
  repoOf: ReturnType<typeof useListedThreads>['repoOf'],
  { worktreeId, executionHostId }: PendingSidebarWorktreeReveal,
  frontKey: string
): boolean {
  return sections.some((section) =>
    section.some(
      ({ paneKey, worktree }) =>
        paneKey === frontKey &&
        worktree.id === worktreeId &&
        (!executionHostId ||
          getWorktreeExecutionHostId(worktree, repoOf(worktree)) === executionHostId)
    )
  )
}

function scrollerOf(
  row: ThreadListRow,
  list: HTMLElement,
  snoozed: HTMLElement | null,
  done: HTMLElement | null
): HTMLElement | null {
  if (row.kind !== 'thread') {
    return list
  }
  return row.archived ? done : row.snoozed ? snoozed : list
}

function revealCappedThread(
  row: ThreadListRow,
  heading: string | undefined,
  groupBy: UnifiedSidebarView['threadGroupBy'],
  build: ThreadListRowsBuilder,
  visibleRows: readonly ThreadListRow[] | undefined
): boolean {
  if (
    row.kind !== 'thread' ||
    row.archived ||
    row.snoozed ||
    groupBy === 'none' ||
    !build.openMore
  ) {
    return false
  }
  const key = heading ? `${heading}:more` : NO_PROJECT_MORE_KEY
  if (build.opened?.has(key)) {
    return false
  }
  // A closed heading can hide the thread even when it fits under the cap.
  const capped = visibleRows ?? build(PROJECTS_OPEN)
  if (capped.some((candidate) => candidate.key === row.key)) {
    return false
  }
  build.openMore(key)
  return true
}

/** The rows have no name to edit in place, so a rename opens the workspace's details. */
function openRenameDialog({ worktreeId, executionHostId }: PendingSidebarWorktreeReveal): void {
  const worktree = useAppStore.getState().getKnownWorktreeById(worktreeId, executionHostId)
  if (worktree) {
    appStoreActions.openModal('edit-meta', {
      worktreeId: worktree.id,
      repoId: worktree.repoId,
      executionHostId: worktree.hostId,
      currentDisplayName: worktree.displayName,
      currentIssue: worktree.linkedIssue,
      currentPR: worktree.linkedPR,
      currentComment: worktree.comment,
      focus: 'displayName'
    })
  }
}

/** A long list draws a far row late and learns heights as it draws, so its row is followed for a few frames. */
function showRow(
  scroller: HTMLElement,
  key: string,
  behavior: ScrollBehavior,
  frames = SETTLING_FRAMES
): void {
  const row = scroller.querySelector(`[data-thread-list-row="${CSS.escape(key)}"]`)
  const settled = row?.closest('[data-testid="virtualized-list"]') === null
  if (row) {
    revealElementInScrollContainer(scroller, row, settled ? behavior : 'instant')
  }
  if (!settled && frames > 0) {
    requestAnimationFrame(() => showRow(scroller, key, behavior, frames - 1))
  }
}

/** Answers "Reveal current" and the app's other reveals with the thread list's own rows. */
export function useThreadListReveal({
  visibleRows,
  build,
  groupBy,
  folded,
  frontKey,
  scroller,
  snoozedScroller,
  doneScroller,
  list,
  filtering,
  onClearFilters
}: {
  visibleRows: readonly ThreadListRow[]
  build: ThreadListRowsBuilder
  groupBy: UnifiedSidebarView['threadGroupBy']
  folded: ReadonlySet<string>
  frontKey: string | undefined
  scroller: HTMLElement | null
  snoozedScroller: HTMLElement | null
  doneScroller: HTMLElement | null
  list: ReturnType<typeof useListedThreads>
  filtering?: boolean
  onClearFilters?: () => void
}): { revealedKey: string | null; mountedKey: string | undefined } {
  const { repoOf } = list
  const revealFilteredWorkspace = useCallback(
    (worktree: Worktree): void => {
      const state = useAppStore.getState()
      if (projectGroupIdFromRepoId(worktree.repoId) === null) {
        revealRepoInProjectFilter(state, worktree.repoId)
      } else {
        // No project to add: the filter leaves out every folder.
        state.setFilterRepoIds([])
      }
      revealHostInHostFilter(state, getWorktreeExecutionHostId(worktree, repoOf(worktree)))
    },
    [repoOf]
  )
  useSidebarRevealRequests({
    // Any other value would make it change the workspace cards' grouping.
    groupBy: 'repo',
    sectionRows: NO_ROWS,
    visibleWorktrees: list.visibleWorktrees,
    visibleFolderWorkspaces: NO_ROWS,
    currentSidebarWorktreeId: list.activeId,
    currentSidebarExecutionHostId: list.activeHostId,
    worktreeMap: useWorktreeMap(),
    worktrees: useAllWorktrees(),
    folderWorkspaces: useAppStoreFields(['folderWorkspaces'], selectFolderWorkspaces),
    hasFilters: list.projectFilter || list.hostIds !== null,
    revealWorkspaceFilters: revealFilteredWorkspace
  })

  const { highlightedRevealRowKey, flashRevealedRow } = useSidebarRevealHighlight()
  // A long list mounts a far row once told it is the active one.
  const [mounted, setMounted] = useState<{ key: string; frontKey: string | undefined }>()
  const mountedKey = mounted && mounted.frontKey === frontKey ? mounted.key : undefined
  const worktreeRequest = useAppStoreKey('pendingRevealWorktree')
  const rowRequest = useAppStoreKey('pendingRevealSidebarRow')
  useEffect(() => {
    const request = worktreeRequest ?? rowRequest
    if (!request || !scroller) {
      return
    }
    const finish = (): void => {
      appStoreActions.clearPendingRevealWorktreeId(worktreeRequest)
      appStoreActions.clearPendingRevealSidebarRow(rowRequest)
    }
    if (worktreeRequest && isPendingRevealOwnedOutsideProjects(worktreeRequest)) {
      if (!isPendingBotsReveal(worktreeRequest)) {
        finish()
      }
      return
    }
    const state = useAppStore.getState()
    if (
      !selectProjectsListed(state) ||
      (worktreeRequest && staysInFoldedSection(worktreeRequest, !selectSidebarProjectsShown(state)))
    ) {
      finish()
      return
    }
    // Only this grouping has project headings; the reveal goes on once the rows have changed.
    if (rowRequest && groupBy !== 'repo' && isProjectSectionGroupKey(rowRequest.rowKey)) {
      const saved = useAppStore.getState().settings?.unifiedSidebarView
      void appStoreActions.updateSettings({
        unifiedSidebarView: { ...saved, threadGroupBy: 'repo' }
      })
      return
    }
    const finishWorkspace = (): void => {
      finish()
      if (worktreeRequest?.beginRename) {
        openRenameDialog(worktreeRequest)
      }
    }
    let rows = visibleRows
    let index = findRow(rows, request, frontKey, repoOf)
    // A hidden thread may precede a visible one in the same workspace.
    if (index === -1 || (worktreeRequest && rows[index].key !== frontKey)) {
      rows = build(PROJECTS_OPEN, { uncapped: true })
      index = findRow(rows, request, frontKey, repoOf)
    }
    if (
      worktreeRequest &&
      (list.snoozed.length > 0 || list.archived.length > 0) &&
      (index === -1 ||
        (frontKey &&
          rows[index].key !== frontKey &&
          isFrontSetAside([list.snoozed.rows(), list.archived], repoOf, worktreeRequest, frontKey)))
    ) {
      rows = build(EVERY_HEADING_OPEN, { uncapped: true })
      index = findRow(rows, request, frontKey, repoOf)
    }
    if (index === -1) {
      if (filtering && onClearFilters) {
        onClearFilters()
        return
      }
      finishWorkspace()
      return
    }
    const row = rows[index]
    if (!worktreeRequest?.keepFolds) {
      const { toggleCollapsedGroup } = appStoreActions
      const headings = headingsAbove(rows, index)
      const closed = headings.filter((key) => folded.has(key) !== EVERY_HEADING_OPEN.has(key))
      closed.forEach((key) => toggleCollapsedGroup(key))
      const hiddenByMore =
        rows !== visibleRows &&
        revealCappedThread(
          row,
          headings[0],
          groupBy,
          build,
          closed.length ? undefined : visibleRows
        )
      const sectionFolded = unfoldProjectsSectionForReveal({
        collapsedGroups: folded,
        toggleGroup: toggleCollapsedGroup
      })
      if (closed.length > 0 || hiddenByMore || sectionFolded) {
        return
      }
    }
    const { key } = row
    const rowScroller = scrollerOf(row, scroller, snoozedScroller, doneScroller)
    setMounted({ key, frontKey })
    if (rowScroller) {
      showRow(rowScroller, key, request.behavior)
    }
    if (request.highlight) {
      flashRevealedRow(key)
    }
    finishWorkspace()
  }, [
    visibleRows,
    worktreeRequest,
    list.snoozed,
    list.archived,
    rowRequest,
    scroller,
    snoozedScroller,
    doneScroller,
    build,
    groupBy,
    folded,
    frontKey,
    repoOf,
    flashRevealedRow,
    filtering,
    onClearFilters
  ])
  return { revealedKey: highlightedRevealRowKey, mountedKey }
}
