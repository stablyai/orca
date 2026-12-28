import { useEffect, useMemo } from 'react'
import { Monitor, Server } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostIdOrDefault,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  expandEquivalentExecutionHostIds,
  pickerExecutionHosts,
  type MergedExecutionHost
} from '#shared/execution-host/managed-orcad-execution-host'
import {
  fullyHiddenProjectGroupIds,
  isRepoHiddenFromProjects
} from '#shared/project/catalog/hidden-projects'
import {
  getFolderWorkspaceExecutionHostIdForRows,
  getProjectGroupExecutionHostIdForRows,
  getVisibleSidebarHostIds
} from '#shared/sidebar-list/hosts/host-filtering'
import type { SidebarListModelArgs } from '../listing/sidebar-list-model'
import { cancelPendingProjectsReveal } from '../navigation/pending-reveal-inputs'

type Props = Pick<
  SidebarListModelArgs,
  'repos' | 'projectGroups' | 'folderWorkspaces' | 'defaultHostId' | 'filterState'
> & { hosts: readonly MergedExecutionHost[] }

const ITEM_CLASS = 'h-6 gap-1.5 px-1 text-xs data-[state=on]:font-semibold'

export function ProjectHostSwitch({
  hosts,
  repos,
  projectGroups,
  folderWorkspaces,
  defaultHostId,
  filterState
}: Props) {
  const t = useTranslate()
  const override = useAppStoreKey('sidebarHostOverride')
  const owners = useMemo(() => {
    const ids = new Set<ExecutionHostId>()
    for (const repo of repos) {
      if (!isRepoHiddenFromProjects(repo)) {
        ids.add(getRepoExecutionHostIdOrDefault(repo, defaultHostId))
      }
    }
    const hiddenGroups = fullyHiddenProjectGroupIds(projectGroups, repos)
    const byId = new Map(projectGroups.map((group) => [group.id, group]))
    for (const group of projectGroups) {
      if (!hiddenGroups.has(group.id)) {
        ids.add(getProjectGroupExecutionHostIdForRows(group, defaultHostId))
      }
    }
    for (const folderWorkspace of folderWorkspaces) {
      ids.add(
        getFolderWorkspaceExecutionHostIdForRows({
          folderWorkspace,
          projectGroup: byId.get(folderWorkspace.projectGroupId),
          defaultHostId
        })
      )
    }
    return ids
  }, [repos, projectGroups, folderWorkspaces, defaultHostId])

  const remoteIds = useMemo(() => {
    const rows = pickerExecutionHosts(hosts).filter((host) => host.id !== LOCAL_EXECUTION_HOST_ID)
    return expandEquivalentExecutionHostIds(
      hosts,
      rows.map((host) => host.id)
    )
  }, [hosts])
  const available = owners.has(LOCAL_EXECUTION_HOST_ID) && remoteIds.some((id) => owners.has(id))
  const visible = getVisibleSidebarHostIds(
    filterState.visibleWorkspaceHostIds,
    filterState.workspaceHostScope
  )
  const local = visible?.length === 1 && visible[0] === LOCAL_EXECUTION_HOST_ID
  const selectedIds = new Set(visible)
  const remote =
    selectedIds.size === remoteIds.length && remoteIds.every((id) => selectedIds.has(id))

  // Follow hosts joining or leaving Remote, without widening a hand-picked menu selection.
  useEffect(() => {
    if (!override) {
      return
    }
    if (!available) {
      appStoreActions.setSidebarHostOverride(null)
    } else if (!override.includes(LOCAL_EXECUTION_HOST_ID) && !remote) {
      appStoreActions.setSidebarHostOverride(remoteIds)
    }
  }, [available, override, remote, remoteIds])

  if (!available) {
    return null
  }
  return (
    <div className="mx-3 mb-1 shrink-0">
      <ToggleGroup
        type="single"
        variant="segmented-card"
        size="xs"
        spacing={0.5}
        className="bg-foreground/7"
        aria-label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.hosts', 'Hosts')}
        value={local ? 'local' : remote ? 'remote' : ''}
        onValueChange={(value) => {
          cancelPendingProjectsReveal()
          appStoreActions.setSidebarHostOverride(
            value === 'local' ? [LOCAL_EXECUTION_HOST_ID] : value === 'remote' ? remoteIds : null
          )
        }}
      >
        <ToggleGroupItem value="local" className={ITEM_CLASS}>
          <Monitor className="size-3.5" aria-hidden />
          <span className="truncate">{t('runtime.health.local', 'Local')}</span>
        </ToggleGroupItem>
        <ToggleGroupItem value="remote" className={ITEM_CLASS}>
          <Server className="size-3.5" aria-hidden />
          <span className="truncate">
            {t('auto.components.sidebar.sidebarHostOptions.remote', 'Remote')}
          </span>
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  )
}
