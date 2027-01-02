import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { WORKTREE_ROW_DRAG_INITIAL_STATE } from '../../worktree-list/drag/row-state'
import { ProjectOrderPreview } from '../../worktree-list/drag/sidebar-project-order'
import {
  useWorktreeSidebarHeaderDrag,
  type WorktreeSidebarHeaderDrag
} from '../../worktree-list/drag/use-header-drag'
import {
  sectionHeaderDragModel,
  type SectionHeaderDragModel
} from '../../worktree-list/rows/section-header-drag-model'
import { renderWorktreeSidebarDropIndicators } from '../../worktree-list/viewport/drop-indicators'
import type { ThreadListHeader, ThreadListRow } from './unified-thread-rows'
import type { useListedThreads } from './use-listed-threads'

type ThreadListProjectDragProps = {
  rows: readonly ThreadListRow[]
  scroller: HTMLDivElement | null
  groupBy: UnifiedSidebarView['threadGroupBy']
  list: Pick<
    ReturnType<typeof useListedThreads>,
    'repos' | 'repoMap' | 'projectGroups' | 'previewProjectOrder'
  >
  children: ReactNode
}
type HeadingSection = { header: GroupHeaderRow; lastRowKey: string }

const ThreadListProjectDragContext = createContext<{
  headerDrag: WorktreeSidebarHeaderDrag
  sections: ReadonlyMap<string, HeadingSection>
} | null>(null)

const NO_SECTIONS: ReadonlyMap<string, HeadingSection> = new Map()
const NO_CARD_ROWS: [] = []
const nothing = () => {}

function projectSections(rows: readonly ThreadListRow[]): ReadonlyMap<string, HeadingSection> {
  const sections = new Map<string, HeadingSection>()
  const open: HeadingSection[] = []
  for (const row of rows) {
    if (row.kind === 'gap') {
      continue
    }
    if (row.kind === 'header') {
      while ((open.at(-1)?.header.projectGroupDepth ?? -1) >= row.depth) {
        open.pop()
      }
      const { key, label, depth, repo, projectGroup } = row
      const section: HeadingSection = {
        header: {
          type: 'header',
          key,
          label,
          count: 0,
          icon: { kind: 'project' },
          repo,
          projectGroup,
          projectGroupDepth: depth
        },
        lastRowKey: key
      }
      sections.set(key, section)
      open.push(section)
    }
    for (const section of open) {
      section.lastRowKey = row.key
    }
  }
  return sections
}

/** Holds the drag apart from the list, so a move redraws only the headings. */
export function ThreadListProjectDrag(props: ThreadListProjectDragProps): React.JSX.Element {
  return (
    <ProjectOrderPreview value={props.list.previewProjectOrder}>
      <HeadingDragProvider {...props} />
    </ProjectOrderPreview>
  )
}

function HeadingDragProvider({
  rows,
  scroller,
  groupBy,
  list: { repos, repoMap, projectGroups },
  children
}: ThreadListProjectDragProps): React.JSX.Element {
  const projectOrderBy = useAppStoreKey('projectOrderBy')
  const canReorder = groupBy === 'repo' && projectOrderBy === 'manual'
  const sections = useMemo(
    () => (canReorder ? projectSections(rows) : NO_SECTIONS),
    [canReorder, rows]
  )
  const headers = useMemo(() => [...sections.values()].map(({ header }) => header), [sections])
  const headerDrag = useWorktreeSidebarHeaderDrag({
    rows: headers,
    renderRows: NO_CARD_ROWS,
    firstHeaderIndex: 0,
    allRepoIds: useMemo(() => repos.map((repo) => repo.id), [repos]),
    repoMap,
    projectGroups,
    groupBy: canReorder ? 'repo' : 'none',
    projectOrderBy,
    scrollRef: useMemo(() => ({ current: scroller }), [scroller]),
    onReorderHostSections: nothing,
    onHostDragActiveChange: nothing,
    onScrollIntent: nothing
  })
  const drag = useMemo(() => ({ headerDrag, sections }), [headerDrag, sections])
  return <ThreadListProjectDragContext value={drag}>{children}</ThreadListProjectDragContext>
}

/** Goes at the top of the scroller, where the drag measures from. */
export function ThreadListProjectDropIndicator(): React.JSX.Element {
  const drag = useContext(ThreadListProjectDragContext)
  return (
    // Down 1px as in the cards list, so the scroller does not cut the line above the first heading.
    <div className="relative top-px h-0">
      {drag &&
        renderWorktreeSidebarDropIndicators({
          headerDrag: drag.headerDrag,
          worktreeDragState: WORKTREE_ROW_DRAG_INITIAL_STATE
        })}
    </div>
  )
}

/** Null for a heading that cannot move. */
export function useThreadHeadingDrag({
  key,
  repo,
  projectGroup
}: ThreadListHeader): SectionHeaderDragModel | null {
  const drag = useContext(ThreadListProjectDragContext)
  const section = drag?.sections.get(key)
  if (!drag || !section) {
    return null
  }
  const model = sectionHeaderDragModel({
    row: section.header,
    headerDrag: drag.headerDrag,
    isRepoHeader: repo !== undefined,
    projectGroupId: projectGroup?.id,
    windowsAcceptDrops: false
  })
  return {
    ...model,
    headerAttributes: {
      ...model.headerAttributes,
      'data-thread-section-last-row': section.lastRowKey
    }
  }
}
