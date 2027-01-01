import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { FolderTree } from 'lucide-react'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { shouldIgnoreRepoHeaderToggle } from '../../worktree-list/rows/header-event-guards'
import {
  getProjectGroupHeaderPaddingLeft,
  PINNED_SECTION_HEADER_PADDING_LEFT
} from '../../worktree-list/rows/indentation'
import {
  ProjectGroupCreateWorkspaceButton,
  ProjectGroupHeaderMenu
} from '../../worktree-list/rows/project-group-header-actions'
import { ProjectHeaderActions } from '../../worktree-list/rows/ProjectHeaderActions'
import {
  RepoHeaderMenuScope,
  RepoHeaderRepoButtons,
  type RepoHeaderProjectActions
} from '../../worktree-list/rows/repo-header-project-actions'
import { SectionHeaderCollapseAffordance } from '../../worktree-list/rows/SectionHeaderCollapseAffordance'
import { SectionHeaderIcon } from '../../worktree-list/rows/SectionHeaderIcon'
import type { ProjectGroupDialogs } from '../../worktree-list/rows/use-project-group-dialogs'
import { FolderGroupWslBridgeOfflineIndicator } from '@/components/sidebar/worktree-list/rows/FolderGroupWslBridgeOfflineIndicator'
import { useThreadHeadingDrag } from './ThreadListProjectDrag'
import { ThreadHeadingWslMark } from './ThreadWslMarks'
import { ThreadMarkGlyph } from './ThreadMarkGlyph'
import { isSectionKey, type ThreadListHeader } from './unified-thread-rows'

const createInProjectGroup = (group: ProjectGroup): void =>
  appStoreActions.openModal('new-workspace-composer', {
    initialProjectGroupId: group.id,
    telemetrySource: 'sidebar'
  })

/** The workspace list's project heading. */
export function UnifiedThreadGroupHeader({
  row,
  offline,
  projectGroups,
  projectActions,
  groupDialogs,
  onToggleAll
}: {
  row: ThreadListHeader
  /** The ended WSL bridge left its project offline. */
  offline: boolean
  projectGroups: readonly ProjectGroup[]
  projectActions: RepoHeaderProjectActions
  groupDialogs: ProjectGroupDialogs
  onToggleAll: (() => void) | null
}): React.JSX.Element {
  const { repo, projectGroup } = row
  const drag = useThreadHeadingDrag(row)
  // Snoozed and Done stand beside the sidebar's sections, so they are titled like them.
  const isSection = isSectionKey(row.key)
  // Alt-click folds every project, as on the cards' headings.
  const toggle = ({ altKey }: { altKey: boolean }): void =>
    altKey && onToggleAll && !isSection
      ? onToggleAll()
      : appStoreActions.toggleCollapsedGroup(row.key)
  return (
    <div
      data-thread-list-row={row.key}
      // As with the cards, only the outermost heading pins.
      className={cn('bg-worktree-sidebar pb-0.5', row.depth === 0 && 'sticky top-0 z-20')}
    >
      <RepoHeaderMenuScope
        repo={repo ?? null}
        hostRepos={row.hostRepos}
        label={row.label}
        projectGroups={projectGroups}
        actions={projectActions}
      >
        <div
          role="button"
          tabIndex={0}
          data-thread-target=""
          {...drag?.headerAttributes}
          {...(drag?.isDraggable ? keepPaneFocusPressProps : null)}
          onPointerDown={drag?.onPointerDown}
          aria-expanded={!row.folded}
          onClick={(event) => {
            if (!shouldIgnoreRepoHeaderToggle(event)) {
              toggle(event)
            }
          }}
          onKeyDown={(event) => {
            if (
              !shouldIgnoreRepoHeaderToggle(event) &&
              (event.key === 'Enter' || event.key === ' ')
            ) {
              event.preventDefault()
              toggle(event)
            }
          }}
          className={cn(
            'group relative flex h-7 w-full cursor-pointer items-center gap-1.5 pr-2 text-left outline-none focus-visible:rounded-md focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
            drag?.isDraggable && 'cursor-grab select-none active:cursor-grabbing',
            drag?.isDragging && 'opacity-50'
          )}
          style={{
            paddingLeft: isSection
              ? PINNED_SECTION_HEADER_PADDING_LEFT
              : getProjectGroupHeaderPaddingLeft(row.depth)
          }}
        >
          {row.agentStatus ? (
            <AgentStateDot state={row.agentStatus} size="lg" title={null} />
          ) : isSection ? null : (
            <SectionHeaderIcon
              repo={repo}
              showsRepoColor={repo !== undefined}
              visual={row.visual ?? { icon: FolderTree, tone: 'text-foreground' }}
            />
          )}
          <div
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5',
              drag?.isDraggable && 'self-stretch',
              // As on the workspace cards' headings: the buttons must not cover the fold arrow.
              (repo || projectGroup) &&
                'can-hover:group-hover:pr-12 can-hover:group-has-[:focus-visible]:pr-12 can-hover:group-has-[button[aria-expanded=true]]:pr-12'
            )}
          >
            <span
              className={cn(
                'min-w-0 truncate leading-4 font-semibold',
                isSection ? 'text-xs text-muted-foreground/80' : 'text-[13px]'
              )}
            >
              {row.label}
            </span>
            <SectionHeaderCollapseAffordance collapsed={row.folded} besideTitle onToggle={toggle} />
            {repo ? (
              <ThreadHeadingWslMark repo={repo} offline={offline} />
            ) : projectGroup && offline ? (
              <FolderGroupWslBridgeOfflineIndicator
                group={projectGroup}
                label={row.label}
                hostId={getRepoExecutionHostId(projectGroup)}
                onDelete={groupDialogs.handleDeleteProjectGroup}
              />
            ) : null}
          </div>
          {row.mark || row.count !== undefined ? (
            // Ends where the rows' corners end.
            <span className="mr-0.5 flex shrink-0 items-center gap-1.5 text-3xs leading-none tabular-nums text-muted-foreground/85">
              {row.mark ? <ThreadMarkGlyph mark={row.mark} quiet /> : null}
              {row.count}
            </span>
          ) : null}
          {repo ? (
            <ProjectHeaderActions>
              <RepoHeaderRepoButtons
                repo={repo}
                hostRepos={row.hostRepos}
                label={row.label}
                pinHost={row.pinHost === true}
                hostLocalized={false}
                startsChat
                projectGroups={projectGroups}
                actions={projectActions}
              />
            </ProjectHeaderActions>
          ) : projectGroup ? (
            <ProjectHeaderActions>
              <ProjectGroupHeaderMenu
                groupId={projectGroup.id}
                hostId={getRepoExecutionHostId(projectGroup)}
                label={row.label}
                projectGroup={projectGroup.parentPath ? projectGroup : null}
                onRefreshProjectGroup={(group) =>
                  void groupDialogs.handleRefreshProjectGroup(group)
                }
                onRename={groupDialogs.handleRenameProjectGroup}
                onDelete={groupDialogs.handleDeleteProjectGroup}
              />
              {projectGroup.parentPath ? (
                <ProjectGroupCreateWorkspaceButton
                  projectGroup={projectGroup}
                  label={row.label}
                  pathStatus={null}
                  disabled={false}
                  onCreate={createInProjectGroup}
                />
              ) : null}
            </ProjectHeaderActions>
          ) : null}
        </div>
      </RepoHeaderMenuScope>
    </div>
  )
}
