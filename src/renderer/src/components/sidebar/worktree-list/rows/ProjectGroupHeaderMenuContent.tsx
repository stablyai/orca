import React from 'react'
import { Layers, RefreshCw, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { claimWindowItems } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { applyMultiRepoProjectUpgradeResult } from '@/lib/workspace/project-group-upgrade'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { getProjectGroupSubtreeIds } from '../../../../../../shared/project/groups/project-groups'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import { getFolderProjectGroupRefreshHandler } from './project-group-folder-refresh'
import { stopRepoHeaderMenuEvent } from './header-event-guards'

/** Project claims for every project in the group and its subgroups, read once when the user clicks. */
function projectGroupWindowClaims(groupId: string, hostId?: ExecutionHostId): ProjectWindowClaim[] {
  const { repos, projectGroups } = useAppStore.getState()
  const groupIds = getProjectGroupSubtreeIds(projectGroups, groupId)
  const claims: ProjectWindowClaim[] = []
  for (const repo of repos) {
    if (!repo.projectGroupId || !groupIds.has(repo.projectGroupId)) {
      continue
    }
    const repoHostId = getRepoExecutionHostId(repo)
    if (hostId && repoHostId !== hostId) {
      continue
    }
    claims.push({ kind: 'project', hostId: repoHostId, repoId: repo.id })
  }
  return claims
}

export function ProjectGroupHeaderMenuContent({
  groupId,
  hostId,
  label,
  projectGroup,
  onRefreshProjectGroup,
  onRename,
  onDelete
}: {
  groupId: string
  hostId?: ExecutionHostId
  label: string
  projectGroup: ProjectGroup | null
  onRefreshProjectGroup?: (projectGroup: ProjectGroup) => void
  onRename: (groupId: string, currentName: string, hostId?: ExecutionHostId) => void
  onDelete: (groupId: string, groupName: string, hostId?: ExecutionHostId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const onRefresh = getFolderProjectGroupRefreshHandler(projectGroup, onRefreshProjectGroup)
  const canUpgradeToMultiRepo = Boolean(
    projectGroup &&
    projectGroup.createdFrom === 'folder-scan' &&
    projectGroup.parentPath &&
    !projectGroup.parentGroupId &&
    !projectGroup.connectionId &&
    (!hostId || hostId === LOCAL_EXECUTION_HOST_ID)
  )
  const handleUpgrade = (): void => {
    void window.api.projectGroups
      .upgradeToMultiRepoProject({ groupId })
      .then(async (result) => {
        if (result.upgraded) {
          await applyMultiRepoProjectUpgradeResult(result)
          if (result.sessionRekeyFailed) {
            toast.warning(
              t(
                'settings.projectGroup.upgradedToMultiRepoSessionRekeyWarning',
                'Upgraded "{{name}}" to a Multi-Repo Project, but existing chats could not be re-linked yet. Restart Orca to finish linking them.',
                { name: label }
              )
            )
          } else {
            toast.success(
              t(
                'settings.projectGroup.upgradedToMultiRepo',
                'Upgraded "{{name}}" to a Multi-Repo Project',
                { name: label }
              )
            )
          }
        }
      })
      .catch((error: unknown) => {
        toast.error(readIpcErrorDetail(error) ?? String(error))
      })
  }
  // Why: one batch claim opens a single window holding every project; main skips the ones it refuses.
  const handleOpenGroupInNewWindow = (): void => {
    const failed = t(
      'sidebar.windowMenu.groupOpenFailed',
      'Could not open project group in a new window.'
    )
    const claims = projectGroupWindowClaims(groupId, hostId)
    if (claims.length === 0) {
      toast.error(failed)
      return
    }
    void claimWindowItems(claims, 'new-window')
      .then((result) => {
        if (!result.ok) {
          toast.error(failed)
        }
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : failed)
      })
  }
  return (
    <DropdownMenuContent
      align="end"
      side="bottom"
      sideOffset={6}
      // Why: Radix portals keep React bubbling through the project header; block menu events from arming row drag/collapse.
      onPointerDown={stopRepoHeaderMenuEvent}
      onMouseDown={stopRepoHeaderMenuEvent}
      onPointerUp={stopRepoHeaderMenuEvent}
      onMouseUp={stopRepoHeaderMenuEvent}
      onClick={stopRepoHeaderMenuEvent}
      onKeyDown={stopRepoHeaderMenuEvent}
    >
      {canUpgradeToMultiRepo ? (
        <DropdownMenuItem onSelect={handleUpgrade}>
          <Layers className="size-3.5" />
          {t('settings.projectGroup.upgradeButton', 'Upgrade to Multi-Repo Project')}
        </DropdownMenuItem>
      ) : null}
      {onRefresh ? (
        <DropdownMenuItem onSelect={onRefresh}>
          <RefreshCw className="size-3.5" />
          {t('auto.components.sidebar.WorktreeList.refreshProjectGroup', 'Refresh projects')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={handleOpenGroupInNewWindow}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('sidebar.windowMenu.openGroupInNewWindow', 'Open Group in New Window')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onRename(groupId, label, hostId)}>
        {t('auto.components.sidebar.WorktreeList.4d7b73658c', 'Rename group')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={() => onDelete(groupId, label, hostId)}>
        {t('auto.components.sidebar.WorktreeList.902115cdbe', 'Delete group')}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
