import { ListFilter } from 'lucide-react'
import { useContext, useMemo } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectProjectStatusDefinitions } from '@/store/workspaces/status/host-workspace-status-columns'
import { translateWorkspaceBoardStatusLabel } from '../../workspace-status/presentation/workspace-board-status-label'
import { getWorkspaceStatusVisualMeta } from '../../workspace-status/presentation/workspace-status'
import { ProjectStatusContext } from '../listing/project-status-filter'
import { setProjectStatusVisibility } from '../listing/project-status-preferences'

export function HiddenStatusCount({ projectKey }: { projectKey: string }) {
  const t = useTranslate()
  const number = useContext(ProjectStatusContext)?.preferences.get(projectKey)?.size
  return number ? (
    <span className="shrink-0 text-xs font-normal text-muted-foreground">
      {t('sidebar.projectStatuses.hidden', '{{number}} hidden', { number })}
    </span>
  ) : null
}

function useProjectStatuses(repo: Repo) {
  const context = useContext(ProjectStatusContext)
  const worktrees = useAllWorktrees()
  const workspaceStatuses = useAppStoreKey('workspaceStatuses')
  const hostWorkspaceStatuses = useAppStoreKey('hostWorkspaceStatuses')
  const removedRuntimeEnvironmentIds = useAppStoreKey('removedRuntimeEnvironmentIds')
  return useMemo(() => {
    if (!context) {
      return null
    }
    const projectKey = context.projectKey(repo.id)
    const hidden = context.preferences.get(projectKey)
    // Include filtered rows so hiding a host's last card never removes the way to restore it.
    const hosts = new Set([getRepoExecutionHostId(repo)])
    const candidates = Object.keys(hostWorkspaceStatuses).length ? worktrees : []
    for (const row of candidates) {
      const host = row.runtimeOwnerEnvironmentId
        ? toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId)
        : row.hostId
      if (
        host?.startsWith('runtime:') &&
        !hosts.has(host) &&
        context.projectKey(row.repoId) === projectKey
      ) {
        hosts.add(host)
      }
    }
    const columns = selectProjectStatusDefinitions(
      { workspaceStatuses, hostWorkspaceStatuses, removedRuntimeEnvironmentIds },
      hosts
    )
    // One project-wide choice per id. Names can differ across paired hosts.
    const statuses = Map.groupBy(columns, (status) => status.id)
    return { projectKey, hidden, statuses }
  }, [
    context,
    repo,
    worktrees,
    workspaceStatuses,
    hostWorkspaceStatuses,
    removedRuntimeEnvironmentIds
  ])
}

export function ProjectStatusMenu({ repo }: { repo: Repo }) {
  const t = useTranslate()
  const project = useProjectStatuses(repo)
  if (!project) {
    return null
  }
  const { projectKey, hidden, statuses } = project
  function save(status?: { id: string; visible: boolean }) {
    if (!setProjectStatusVisibility(projectKey, status)) {
      toast.error(t('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."))
    }
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ListFilter className="size-3.5" />
        {t('sidebar.projectStatuses.title', 'Show by status')}
        <HiddenStatusCount projectKey={projectKey} />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable>
        {Array.from(statuses, ([id, definitions]) => {
          const meta = getWorkspaceStatusVisualMeta(definitions[0], t)
          const names = new Set(
            definitions.map((status) => translateWorkspaceBoardStatusLabel(status, t))
          )
          return (
            <DropdownMenuCheckboxItem
              key={id}
              checked={!hidden?.has(id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => save({ id, visible: checked === true })}
            >
              <meta.icon className={cn('size-3.5', meta.tone)} />
              {[...names].sort().join(' / ')}
            </DropdownMenuCheckboxItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!hidden?.size} onSelect={() => save()}>
          {t('sidebar.projectStatuses.reset', 'Show all statuses')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
