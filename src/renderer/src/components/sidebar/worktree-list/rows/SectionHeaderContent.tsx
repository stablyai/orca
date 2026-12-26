import React from 'react'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/class-names'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import { getRepoForkParent } from '../../../../../../shared/project/host-setup/repo-fork-parent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspacePathStatus } from '../../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import { FolderGroupWslBridgeOfflineIndicator } from './FolderGroupWslBridgeOfflineIndicator'
import type { ProjectHeaderHostContext } from './project-header-host-context'
import { ProjectHeaderHostLabel } from './ProjectHeaderHostLabel'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

export function SectionHeaderTitle({
  isPinnedHeader,
  headerTitleTone,
  label,
  row,
  hostContext,
  projectGroupPathStatus,
  folderBackedProjectGroup,
  projectGroupHostIdForHeader,
  isRepoHeader,
  onDeleteProjectGroup
}: {
  isPinnedHeader: boolean
  headerTitleTone: string
  label: string
  row: GroupHeaderRow
  hostContext: ProjectHeaderHostContext | undefined
  projectGroupPathStatus: FolderWorkspacePathStatus | null
  folderBackedProjectGroup: ProjectGroup | null
  projectGroupHostIdForHeader: ExecutionHostId | undefined
  isRepoHeader: boolean
  onDeleteProjectGroup: ComponentProps<typeof FolderGroupWslBridgeOfflineIndicator>['onDelete']
}): React.JSX.Element {
  return (
    <div className={cn('min-w-0', isPinnedHeader ? undefined : 'flex-1')}>
      <div className="flex min-w-0 items-center gap-1.5">
        <div className={cn('min-w-0 truncate text-[13px] leading-4', headerTitleTone)}>{label}</div>
        {hostContext ? <ProjectHeaderHostLabel context={hostContext} /> : null}
        <RepoForkIndicator upstream={getRepoForkParent(row.repo)} />
        <FolderPathStatusIndicator status={projectGroupPathStatus} />
        <FolderGroupWslBridgeOfflineIndicator
          group={folderBackedProjectGroup}
          label={label}
          hostId={projectGroupHostIdForHeader}
          onDelete={onDeleteProjectGroup}
        />
        {isRepoHeader ? (
          <RepoScanUnavailableIndicator repo={row.repo!} headerHostId={row.hostId} />
        ) : null}
      </div>
    </div>
  )
}
