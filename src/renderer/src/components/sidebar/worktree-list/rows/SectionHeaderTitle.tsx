import React from 'react'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import { cn } from '@/lib/class-names'
import { getRepoForkParent } from '#shared/project/host-setup/repo-fork-parent'
import type { GroupHeaderRow } from '#shared/sidebar-list/row-types'
import { COMPACT_TREE_REVEAL } from './compact-tree-reveal'
import { FolderGroupWslBridgeOfflineIndicator } from './FolderGroupWslBridgeOfflineIndicator'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import { HiddenWorktreesMark } from './HiddenWorktreesMark'
import { ProjectHeaderHostLabel } from './ProjectHeaderHostLabel'
import type { ProjectHeaderHostContext } from './project-header-host-context'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
import type { SectionHeaderRowContext } from './section-header-row-context'

/** A section header's name, then the marks that belong beside it. */
export function SectionHeaderTitle({
  ctx,
  row,
  label,
  titleTone,
  hostContext,
  collapseAffordance,
  folderGroup,
  folderGroupHostId,
  folderPathStatus
}: {
  ctx: SectionHeaderRowContext
  row: GroupHeaderRow
  label: string
  titleTone: string
  hostContext: ProjectHeaderHostContext | undefined
  collapseAffordance: React.ReactNode
  folderGroup: React.ComponentProps<typeof FolderGroupWslBridgeOfflineIndicator>['group']
  folderGroupHostId: React.ComponentProps<typeof FolderGroupWslBridgeOfflineIndicator>['hostId']
  folderPathStatus: React.ComponentProps<typeof FolderPathStatusIndicator>['status']
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className={cn('min-w-0 truncate text-[13px] leading-4', titleTone)}>{label}</div>
      {collapseAffordance}
      {hostContext ? (
        <ProjectHeaderHostLabel
          context={hostContext}
          className={row.treeRow === 'group' ? COMPACT_TREE_REVEAL : undefined}
        />
      ) : null}
      <RepoForkIndicator upstream={getRepoForkParent(row.repo)} />
      <HiddenWorktreesMark row={row} label={label} actions={ctx.hiddenWorktrees} />
      <FolderPathStatusIndicator status={folderPathStatus} />
      <FolderGroupWslBridgeOfflineIndicator
        group={folderGroup}
        label={label}
        hostId={folderGroupHostId}
        onDelete={ctx.onDeleteProjectGroup}
      />
      {ctx.groupBy === 'repo' && row.repo ? (
        <RepoScanUnavailableIndicator repo={row.repo} headerHostId={row.hostId} />
      ) : null}
    </div>
  )
}
