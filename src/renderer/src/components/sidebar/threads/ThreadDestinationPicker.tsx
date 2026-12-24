import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useRef, useState } from 'react'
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
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ThreadDestination } from './start-thread'
import {
  collectThreadDestinationOptions,
  matchThreadDestination,
  type ThreadDestinationStore
} from './thread-destinations'

type Props = {
  store: ThreadDestinationStore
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

export function ThreadDestinationChoices({
  store,
  isBot,
  onSelect,
  heading,
  showHome = true
}: Pick<Props, 'store' | 'isBot'> & {
  onSelect: (target: ThreadDestination) => void
  heading?: string
  showHome?: boolean
}) {
  const t = useTranslate()
  const list = useRef<HTMLDivElement>(null)
  const current = useAppStoreKey('activeWorktreeId')
  const currentHost = useAppStoreKey('activeWorkspaceExecutionHostId')
  const environments = useAppStoreKey('runtimeEnvironments')
  const ssh = useAppStoreKey('sshTargetLabels')
  const label = t('threads.location', 'New thread in…')
  const groupHeading = heading ?? label
  const destinations = collectThreadDestinationOptions(store, isBot, {
    current,
    currentHost,
    environments,
    ssh
  })
  return (
    <Command label={groupHeading} density="menu" filter={matchThreadDestination}>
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
        <CommandGroup heading={groupHeading} variant="menu">
          {showHome && !isWebClientLocation() && (
            <CommandItem
              value="home"
              keywords={[t('threads.home', 'Home')]}
              onSelect={() => onSelect(null)}
            >
              <House className="size-4" />
              {t('threads.home', 'Home')}
            </CommandItem>
          )}
          {destinations.map(({ key, workspace, hostId, hostName, repo, title, current }) => (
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
              onSelect={() => onSelect({ id: workspace.id, hostId })}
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
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

export function ThreadDestinationPicker({ store, busy, isBot, launch }: Props) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = t('threads.location', 'New thread in…')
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
        <ThreadDestinationChoices store={store} isBot={isBot} onSelect={select} />
      </PopoverContent>
    </Popover>
  )
}
