import type React from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspacePathStatus } from '../../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import {
  isSingleHostProjectHeader,
  type GroupHeaderRow
} from '../../../../../../shared/sidebar-list/row-types'
import { isFolderWorkspaceCreateDisabled } from './FolderPathStatusIndicator'
import {
  ProjectGroupCreateWorkspaceButton,
  ProjectGroupHeaderMenu
} from './project-group-header-actions'
import { ProjectChatHeaderButton } from './project-header-parts'
import { ProjectHeaderActions } from './ProjectHeaderActions'
import { RepoHeaderRepoButtons } from './repo-header-project-actions'
import type { SectionHeaderRowContext } from './section-header-row-context'

/** A header's trailing buttons, after the collapse chevron passed as `children`. */
export function SectionHeaderActions({
  ctx,
  row,
  label,
  projectGroupId,
  projectGroupHostId,
  folderBackedProjectGroup,
  folderPathStatus,
  children
}: {
  ctx: SectionHeaderRowContext
  row: GroupHeaderRow
  label: string
  /** Set only on a project group's own header. */
  projectGroupId: string | undefined
  projectGroupHostId: ExecutionHostId | undefined
  folderBackedProjectGroup: ProjectGroup | null
  folderPathStatus: FolderWorkspacePathStatus | null
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <ProjectHeaderActions>
      {children}

      {projectGroupId ? (
        <ProjectGroupHeaderMenu
          groupId={projectGroupId}
          hostId={projectGroupHostId}
          label={label}
          projectGroup={folderBackedProjectGroup}
          onRefreshProjectGroup={ctx.onRefreshProjectGroup}
          onRename={ctx.onRenameProjectGroup}
          onDelete={ctx.onDeleteProjectGroup}
        />
      ) : null}

      {folderBackedProjectGroup ? (
        <ProjectGroupCreateWorkspaceButton
          projectGroup={folderBackedProjectGroup}
          label={label}
          pathStatus={folderPathStatus}
          disabled={isFolderWorkspaceCreateDisabled(folderPathStatus)}
          onCreate={ctx.onCreateFolderWorkspace}
        />
      ) : null}

      {ctx.projectTree && row.repo && ctx.groupBy === 'repo' ? (
        <ProjectChatHeaderButton repo={row.repo} label={label} hostId={row.hostId} />
      ) : null}

      {row.repo && ctx.groupBy === 'repo' ? (
        <RepoHeaderRepoButtons
          repo={row.repo}
          iconRepo={row.iconRepo}
          hostRepos={row.hostRepos}
          label={label}
          pinHost={isSingleHostProjectHeader(row)}
          hostLocalized={row.hostId !== undefined}
          projectGroups={ctx.projectGroups}
          actions={ctx.projectActions}
        />
      ) : null}
    </ProjectHeaderActions>
  )
}
