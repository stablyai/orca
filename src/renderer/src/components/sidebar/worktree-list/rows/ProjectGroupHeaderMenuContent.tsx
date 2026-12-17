import React from 'react'
import { ArrowUpRight, Layers, RefreshCw, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  claimWindowItems,
  currentWindowKey,
  focusWindowByKey,
  getWindowMoveDestinations,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectProjectGroupRemovalTargets } from '@/store/project-groups/project-group-removal-targets'
import { applyMultiRepoProjectUpgradeResult } from '@/lib/workspace/project-group-upgrade'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type ProjectWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import { getFolderProjectGroupRefreshHandler } from './project-group-folder-refresh'
import { stopRepoHeaderMenuEvent } from './header-event-guards'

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
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const onRefresh = getFolderProjectGroupRefreshHandler(projectGroup, onRefreshProjectGroup)
  // Every project of the group and its subgroups.
  const groupClaims: ProjectWindowClaim[] = selectProjectGroupRemovalTargets(
    projectGroups,
    repos,
    groupId,
    hostId
  ).projects.map((project) => ({ kind: 'project', hostId: project.hostId, repoId: project.id }))
  // Why: this content stays mounted while the menu is closed; re-render when windows change.
  useWindowOwnershipSnapshot()
  const destinations = groupClaims.map((claim) => getWindowMoveDestinations(claim))
  // Same gate as a single project's menu (desktop window RPC, hydrated ownership), and never on paired web.
  const supportsWindows = !isPairedWebClientWindow() && destinations.some((d) => d !== null)
  // Set when the whole group already sits in one other window, even beside other projects: show it, do not split it.
  const owners = new Set(destinations.map((d) => d?.currentOwnerWindowKey))
  const [owner] = owners
  const soleTargetWindowKey =
    owners.size === 1 && owner && owner !== MAIN_WINDOW_KEY && owner !== currentWindowKey()
      ? owner
      : null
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
    void claimWindowItems(groupClaims, 'new-window')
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
      {supportsWindows && soleTargetWindowKey ? (
        <DropdownMenuItem
          onSelect={() =>
            void focusWindowByKey(soleTargetWindowKey).catch((error: unknown) => {
              console.warn('[ownership] Show group window failed:', error)
            })
          }
        >
          <ArrowUpRight className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </DropdownMenuItem>
      ) : null}
      {supportsWindows && !soleTargetWindowKey ? (
        <DropdownMenuItem onSelect={handleOpenGroupInNewWindow}>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('sidebar.windowMenu.openGroupInNewWindow', 'Open Group in New Window')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => onRename(groupId, label, hostId)}>
        {t('auto.components.sidebar.WorktreeList.4d7b73658c', 'Rename group')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={() => onDelete(groupId, label, hostId)}>
        {t('auto.components.sidebar.WorktreeList.902115cdbe', 'Delete group')}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
