import React from 'react'
import {
  CircleX,
  Eye,
  EyeOff,
  FolderInput,
  FolderTree,
  Moon,
  // `Shapes` is lucide-react's own export name; exempted in config/oxlint-anti-slop.json.
  Shapes,
  SlidersHorizontal,
  Trash2
} from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getRepositoryIconSectionId } from '@/components/settings/repository/repository-settings-targets'
import { WslMoveProjectMenuItem } from '@/components/wsl-move/WslMoveProjectMenuItem'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type {
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getRepoExecutionHostIdOrDefault,
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import '../../../../../../shared/worktree/visibility/ownership'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../../../shared/worktree/visibility/external-worktree-visibility'
import { setProjectHidden } from '../../hidden-projects/set-project-hidden'
import { stopRepoHeaderMenuEvent } from './header-event-guards'
import type { RepoHeaderProjectActions } from './repo-header-project-actions'
import { hasSleepableWorkspaceActivity } from '../../workspace-actions/context-menu/workspace-lineage-menu-actions'
import { sleepWorktreesAfterMenuClose } from '../../workspace-actions/sleep/sleep-twin-confirmation'
import {
  RepoHeaderWindowMenuItems,
  type ResolvedProjectWindowEntry
} from './RepoHeaderWindowMenuItems'

function getWorktreeVisibilityMenuLabel(
  repo: Repo,
  visibilityDefaults?: WorktreeVisibilityDefaults,
  t: Translate = translate
): string {
  const visibility = effectiveExternalWorktreeVisibility(
    repo,
    isLegacyRepoForExternalWorktreeVisibility(repo),
    visibilityDefaults
  )
  return visibility === 'show'
    ? t(
        'auto.components.sidebar.repoHeaderProjectActions.hideNonOrcaWorktrees',
        'Hide non-Orca worktrees'
      )
    : t(
        'auto.components.sidebar.repoHeaderProjectActions.showHiddenWorktrees',
        'Show hidden worktrees'
      )
}

type HeaderRepos = {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
  hostRepoIds?: ReadonlyMap<string, readonly string[]>
}

/** Awake workspaces of the header's repos, only on the hosts it shows: a host twin shares the workspace id. */
function awakeProjectWorktrees(
  state: AppState,
  { repo, hostRepos, hostRepoIds }: HeaderRepos
): Worktree[] {
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const hostIdsByRepoId = new Map<string, Set<string>>()
  const add = (hostId: string, repoId: string) =>
    hostIdsByRepoId.set(repoId, (hostIdsByRepoId.get(repoId) ?? new Set()).add(hostId))
  for (const [hostId, hostRepo] of hostRepos ?? [
    [getRepoExecutionHostIdOrDefault(repo, defaultHostId), repo] as const
  ]) {
    add(hostId, hostRepo.id)
  }
  for (const [hostId, repoIds] of hostRepoIds ?? []) {
    repoIds.forEach((repoId) => add(hostId, repoId))
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  return [...hostIdsByRepoId].flatMap(([repoId, hostIds]) => {
    const ownRepo = state.repos.find((candidate) => candidate.id === repoId)
    return (worktreesByRepo[repoId] ?? []).filter(
      (worktree) =>
        hostIds.has(getWorktreeExecutionHostId(worktree, ownRepo, defaultHostId)) &&
        hasSleepableWorkspaceActivity(worktree.id, state)
    )
  })
}

// Its own component: menu items mount only while the menu is open, so the store read stays cheap.
function SleepAllWorkspacesMenuItem(headerRepos: HeaderRepos): React.JSX.Element {
  const t = useTranslate()
  const count = useAppStore((s) => awakeProjectWorktrees(s, headerRepos).length)
  return (
    <DropdownMenuItem
      disabled={count === 0}
      onSelect={() =>
        sleepWorktreesAfterMenuClose(awakeProjectWorktrees(useAppStore.getState(), headerRepos))
      }
    >
      <Moon className="size-3.5" />
      {t(
        'auto.components.sidebar.repoHeaderProjectActions.sleepAllWorkspaces',
        'Sleep All Workspaces ({{value0}})',
        { value0: count }
      )}
    </DropdownMenuItem>
  )
}

export function RepoHeaderProjectActionsMenuContent({
  repo,
  hostRepos,
  hostRepoIds,
  label,
  projectGroups,
  actions,
  resolvedWindowEntries,
  align = 'end',
  sideOffset = 6
}: {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
  hostRepoIds?: ReadonlyMap<string, readonly string[]>
  label: string
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
  resolvedWindowEntries: readonly ResolvedProjectWindowEntry[] | null
  align?: 'start' | 'end'
  sideOffset?: number
}): React.JSX.Element {
  const t = useTranslate()
  // A header spanning hosts acts on every copy it shows, as Hide does.
  const projectRepos = hostRepos ? [...hostRepos.values()] : [repo]
  return (
    <DropdownMenuContent
      align={align}
      side="bottom"
      sideOffset={sideOffset}
      // Why: Radix portals keep React bubbling through the project header; block menu events from arming row drag/collapse.
      onPointerDown={stopRepoHeaderMenuEvent}
      onMouseDown={stopRepoHeaderMenuEvent}
      onPointerUp={stopRepoHeaderMenuEvent}
      onMouseUp={stopRepoHeaderMenuEvent}
      onClick={stopRepoHeaderMenuEvent}
      onKeyDown={stopRepoHeaderMenuEvent}
    >
      <DropdownMenuItem onSelect={() => actions.onOpenRepoSettings(repo.id)}>
        <SlidersHorizontal className="size-3.5" />
        {t('auto.components.sidebar.WorktreeList.2cdffbc728', 'Project Settings')}
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() => actions.onOpenRepoSettings(repo.id, getRepositoryIconSectionId(repo.id))}
      >
        <Shapes className="size-3.5" />
        {t('auto.components.sidebar.WorktreeList.e82d3589a1', 'Change Project Icon')}
      </DropdownMenuItem>
      {isGitRepoKind(repo) ? (
        <DropdownMenuItem onSelect={() => actions.onOpenWorktreeVisibility(repo)}>
          <Eye className="size-3.5" />
          {getWorktreeVisibilityMenuLabel(repo, actions.getWorktreeVisibilityDefaults(repo), t)}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => actions.onCreateGroupFromRepo(repo)}>
        {/* Not FolderPlus: that now means "Add project" in the sidebar header above. */}
        <FolderTree className="size-3.5" />
        {t('auto.components.sidebar.WorktreeList.cbfd565f83', 'New group from project')}
      </DropdownMenuItem>
      {projectGroups.length > 0 ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <FolderInput className="size-3.5" />
            {t('auto.components.sidebar.WorktreeList.4a08fb55f2', 'Move to group')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {projectGroups.map((group) => (
              <DropdownMenuItem
                key={group.id}
                disabled={repo.projectGroupId === group.id}
                onSelect={() => actions.onMoveProjectToGroup(repo, group.id)}
              >
                <span className="max-w-48 truncate">{group.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      {repo.projectGroupId ? (
        <DropdownMenuItem onSelect={() => actions.onRemoveProjectFromGroup(repo)}>
          <CircleX className="size-3.5" />
          {t('auto.components.sidebar.WorktreeList.64e55f7f01', 'Remove from group')}
        </DropdownMenuItem>
      ) : null}
      <WslMoveProjectMenuItem repo={repo} />
      <SleepAllWorkspacesMenuItem repo={repo} hostRepos={hostRepos} hostRepoIds={hostRepoIds} />
      <RepoHeaderWindowMenuItems resolvedEntries={resolvedWindowEntries} />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => void setProjectHidden(projectRepos, true, label)}>
        <EyeOff className="size-3.5" />
        {t('sidebar.hiddenProjects.hideFromSidebar', 'Hide from Sidebar')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={() => actions.onRemoveProject(repo)}>
        <Trash2 className="size-3.5" />
        {t('auto.components.sidebar.WorktreeList.c83968f87f', 'Remove Project')}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
