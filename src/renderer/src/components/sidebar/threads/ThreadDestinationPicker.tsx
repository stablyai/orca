import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { useRef, useState } from 'react'
import { ChevronDown, Folder, LoaderCircle, SquarePen } from 'lucide-react'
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
import { composedCommandFilter } from '@/components/ui/command-composed-filter'
import { RepoMark } from '@/components/repo/RepoMark'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  type ActivityStamps,
  type WorkspaceActivityStampSlots,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { isActiveSidebarWorkspace } from '#shared/sidebar-list/selection/active-workspace'
import type { Worktree } from '#shared/worktree/types'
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
  if (isWebClientLocation()) {
    return null
  }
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

let cachedSearch = ''
let cachedSearchWords: ReturnType<typeof toSearchWords> = []

function getSearchWords(search: string) {
  if (search !== cachedSearch) {
    cachedSearch = search
    cachedSearchWords = toSearchWords(search)
  }
  return cachedSearchWords
}

/** Matches words, not scattered letters; the row's name is its first keyword. */
export function matchDestination(_id: string, search: string, keywords: string[] = []) {
  const [name = '', ...context] = keywords
  const query = foldSearchText(search.trim().normalize())
  const normalized = foldSearchText(name.normalize())
  if (normalized === query) {
    return 1
  }
  if (normalized.startsWith(query)) {
    return 0.9
  }
  if (normalized.endsWith(query)) {
    return 0.85
  }
  if (normalized.includes(query)) {
    return 0.8
  }
  if (context.some((field) => foldSearchText(field.normalize()).includes(query))) {
    return 0.6
  }
  const searchWords = getSearchWords(search)
  if (searchWords.length > 1) {
    if (searchWords.every((word) => includesComposedSearchText(normalized, word))) {
      return 0.7
    }
    const allFields = foldSearchText([name, ...context].filter(Boolean).join('\n'))
    if (searchWords.every((word) => includesComposedSearchText(allFields, word))) {
      return 0.6
    }
  }
  const rawScore = composedCommandFilter(name, query)
  // Raw scoring keeps baseline cmdk ranking when folding changes nothing beyond lowercase.
  const folded = foldSearchText(name)
  const foldedScore =
    folded === name.toLowerCase() ? rawScore : composedCommandFilter(folded, query)
  return Math.max(rawScore, foldedScore) * 0.5
}

/** The live stamp tables are written in place, so holding the order still takes a copy. */
function copyActivityStamps(): WorkspaceActivityStampSlots {
  const { worktreeActivityStamps, folderActivityStamps } = useAppStore.getState()
  const copy = ({ table }: ActivityStamps): ActivityStamps => ({
    table: { ...table, byKey: new Map(table.byKey) }
  })
  return {
    worktreeActivityStamps: copy(worktreeActivityStamps),
    folderActivityStamps: copy(folderActivityStamps)
  }
}

export function ThreadDestinationPicker({ store, busy, isBot, launch }: Props) {
  const t = useTranslate()
  // Set while open; taken once so background work can't move rows under the pointer.
  const [stamps, setStamps] = useState<WorkspaceActivityStampSlots | null>(null)
  const open = stamps !== null
  const label = t('threads.location', 'New thread in…')
  const list = useRef<HTMLDivElement>(null)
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
  if (stamps) {
    const worktrees = selectWorktreesByRepo(store)
    const folders = selectFolderWorkspaces(store).flatMap((folder) => {
      const group = findIndexedProjectGroupOwner(
        store.projectGroups,
        folder.projectGroupId,
        folder.executionHostId || folder.connectionId ? getRepoExecutionHostId(folder) : undefined
      )
      return group
        ? [
            getFolderWorkspaceWorktree(folder, {
              hostId: getRepoExecutionHostId(group),
              connectionId: folder.connectionId ?? group.connectionId ?? null
            })
          ]
        : []
    })
    const workspaces = [...getIndexedAllWorktrees(worktrees), ...folders]
    for (const workspace of withWorkspaceActivityStamps(workspaces, stamps)) {
      if (
        workspace.isArchived ||
        workspace.isBare ||
        workspace.botOwner ||
        workspace.orchestrationProvenance ||
        isBot(workspace)
      ) {
        continue
      }
      const hostId =
        workspace.hostId ??
        resolveQualifiedWorktreeExecutionOwner(worktrees, store.repos, workspace.id)?.hostId
      if (!hostId) {
        continue
      }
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
        current: isActiveSidebarWorkspace(
          {
            id: workspace.id,
            hostId,
            runtimeOwnerEnvironmentId: workspace.runtimeOwnerEnvironmentId
          },
          { worktreeId: current, hostId: currentHost }
        )
      })
    }
    destinations.sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        b.workspace.lastActivityAt - a.workspace.lastActivityAt
    )
  }
  function select(target: ThreadDestination) {
    setStamps(null)
    launch(target)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!busy || !next) {
          setStamps(next ? copyActivityStamps() : null)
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
        <Command label={label} density="menu" filter={matchDestination}>
          <CommandInput
            variant="menu"
            onValueChange={() => {
              // cmdk can scroll the previous selection while it reorders results, especially on clear.
              requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }))
            }}
            placeholder={t('threads.search', 'Search workspaces…')}
          />
          <CommandList ref={list} className="[overflow-anchor:none]">
            <CommandEmpty>{t('threads.noMatch', 'No matching workspaces')}</CommandEmpty>
            <CommandGroup heading={label} variant="menu">
              {!isWebClientLocation() && (
                <CommandItem
                  value="home"
                  keywords={[t('threads.home', 'No project')]}
                  onSelect={() => select(null)}
                >
                  <Folder className="size-4" />
                  {t('threads.home', 'No project')}
                </CommandItem>
              )}
              {destinations.map(({ workspace, hostId, hostName, repo, title, current }) => {
                const key = composeWorktreeHostIdentity(hostId, workspace.id)
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    keywords={[
                      getActivityThreadWorkspaceTitle(workspace),
                      title,
                      workspace.path,
                      workspace.branch,
                      hostName ?? ''
                    ]}
                    onSelect={() => select({ id: workspace.id, hostId })}
                  >
                    {repo ? <RepoMark repo={repo} /> : <Folder className="size-4" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{title}</span>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="block truncate text-3xs text-muted-foreground">
                            {[hostName, workspace.path].filter(Boolean).join(' · ')}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-80 wrap-anywhere">
                          {workspace.path}
                        </TooltipContent>
                      </Tooltip>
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
