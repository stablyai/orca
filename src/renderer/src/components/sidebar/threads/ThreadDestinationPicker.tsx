import { useState } from 'react'
import { ChevronDown, Folder, House, LoaderCircle, SquarePen } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty,
  CommandGroup
} from '@/components/ui/command'
import { RepoMark } from '@/components/repo/RepoMark'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { getFolderWorkspaceWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  type ExecutionHostId,
  getWorktreeExecutionHostId,
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ThreadDestination } from './start-thread'

type Props = {
  store: Pick<
    ActivityThreadSnapshot['storeData'],
    'repos' | 'repoMap' | 'projectGroups' | 'folderWorkspaces' | 'worktreesByRepo'
  >
  busy: boolean
  isBot: (workspace: Worktree) => boolean
  launch: (target: ThreadDestination) => void
}

export function NewThreadButton({ busy, launch }: Pick<Props, 'busy' | 'launch'>) {
  const t = useTranslate()
  const label = t('threads.new', 'New thread')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          disabled={busy}
          aria-label={label}
          onClick={() => void launch(null)}
        >
          {busy ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <SquarePen className="size-3.5" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function ThreadDestinationPicker({ store, busy, isBot, launch }: Props) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = t('threads.location', 'New thread in…')
  const current = useAppStoreKey('activeWorktreeId')
  const currentHost = useAppStoreKey('activeWorkspaceExecutionHostId')
  const environments = useAppStoreKey('runtimeEnvironments')
  const ssh = useAppStoreKey('sshTargetLabels')
  const destinations: {
    workspace: Worktree
    hostId: ExecutionHostId
    hostName: string | null
    repo: Props['store']['repos'][number] | null
    title: string
    current: boolean
  }[] = []
  if (open) {
    const folders = selectFolderWorkspaces(store).flatMap((folder) => {
      const hostId = getFolderWorkspaceHostId(folder, store.projectGroups)
      const group = store.projectGroups.find(
        (group) => group.id === folder.projectGroupId && getRepoExecutionHostId(group) === hostId
      )
      return group
        ? [
            getFolderWorkspaceWorktree(folder, {
              hostId,
              connectionId: folder.connectionId ?? group.connectionId ?? null
            })
          ]
        : []
    })
    for (const workspace of [...getIndexedAllWorktrees(selectWorktreesByRepo(store)), ...folders]) {
      if (
        workspace.isArchived ||
        workspace.isBare ||
        workspace.botOwner ||
        workspace.orchestrationProvenance ||
        isBot(workspace)
      ) {
        continue
      }
      const hostId = getWorktreeExecutionHostId(workspace, store.repoMap.get(workspace.repoId))
      const host = parseRoutableExecutionHostId(hostId)
      if (!host) {
        continue
      }
      const repo = findIndexedRepoOwnerForHost(store.repos, workspace.repoId, hostId)
      const hostName =
        host.kind === 'runtime'
          ? (environments.find((env) => env.id === host.environmentId)?.name ?? host.environmentId)
          : host.kind === 'ssh'
            ? (ssh.get(host.targetId) ?? host.targetId)
            : null
      const name = getActivityThreadWorkspaceTitle(workspace)
      const title = [repo?.displayName !== name ? repo?.displayName : null, name]
        .filter(Boolean)
        .join(' / ')
      destinations.push({
        workspace,
        hostId,
        hostName,
        repo,
        title,
        current: workspace.id === current && (!currentHost || hostId === currentHost)
      })
    }
    destinations.sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        b.workspace.lastActivityAt - a.workspace.lastActivityAt
    )
  }
  function select(target: ThreadDestination) {
    setOpen(false)
    launch(target)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!busy || !next) {
          setOpen(next)
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost-muted" size="icon-xs" aria-disabled={busy} aria-label={label}>
              <ChevronDown className="size-3.5" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-80"
        onCloseAutoFocus={(event) => {
          const active = document.activeElement
          if (
            active &&
            active !== document.body &&
            event.target instanceof HTMLElement &&
            !event.target.contains(active)
          ) {
            event.preventDefault()
          }
        }}
      >
        <Command label={label} density="menu">
          <CommandInput variant="menu" placeholder={t('threads.search', 'Search workspaces…')} />
          <CommandList>
            <CommandEmpty>{t('threads.noMatch', 'No matching workspaces')}</CommandEmpty>
            <CommandGroup heading={label} variant="menu">
              <CommandItem
                value="home"
                keywords={[t('threads.home', 'Home')]}
                onSelect={() => select(null)}
              >
                <House className="size-4" />
                {t('threads.home', 'Home')}
              </CommandItem>
              {destinations.map(({ workspace, hostId, hostName, repo, title, current }) => {
                const key = composeWorktreeHostIdentity(hostId, workspace.id)
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    keywords={[title, workspace.path, workspace.branch, hostName ?? '']}
                    title={workspace.path}
                    onSelect={() => select({ id: workspace.id, hostId })}
                  >
                    {repo ? <RepoMark repo={repo} /> : <Folder className="size-4" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{title}</span>
                      <span className="block truncate text-3xs text-muted-foreground">
                        {[hostName, workspace.path].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {current && (
                      <span className="text-3xs text-muted-foreground">
                        {t('threads.currentLabel', 'Current')}
                      </span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
