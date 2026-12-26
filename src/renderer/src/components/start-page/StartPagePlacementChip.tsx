import { useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, GitBranch, House, Link2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { branchDisplayName } from '@/components/sidebar/workspace-card/identity/worktree-branch-display'
import { matchDestination } from '@/components/sidebar/threads/ThreadDestinationPicker'
import { useUnifiedThreads } from '@/components/sidebar/threads/unified/unified-threads-store'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { focusStartPageField } from './start-page-focus'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  PICKER_ROW_SUBTITLE_CLASS,
  PICKER_ROW_TITLE_CLASS
} from '../new-workspace/type-ahead/type-ahead-combobox-styles'

const NEW_WORKSPACE = 'new-workspace'

/** The page's "where" choice: in the project folder, a new workspace, or one that exists. */
export function StartPagePlacementChip({
  value,
  workspaces,
  isGit,
  onChange,
  onBrowseSources
}: {
  value: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  onChange: (workspace: Worktree | null) => void
  onBrowseSources: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  // Where typing goes on once the menu has closed.
  const picked = useRef<'task' | 'name' | null>(null)
  const openThreads = useUnifiedThreads((state) => state.threads)
  const threadCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { worktree } of openThreads) {
      const key = getWorktreeHostIdentity(worktree)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [openThreads])
  const main = workspaces.find((row) => row.isMainWorktree) ?? null
  const others = workspaces.filter((row) => row !== main)
  const nameOf = (row: Worktree): string =>
    row === main
      ? isGit && row.branch
        ? t('startPage.onBranch', 'On {{branch}}', { branch: branchDisplayName(row.branch) })
        : t('startPage.inFolder', 'In the folder')
      : row.displayName.trim() || branchDisplayName(row.branch)
  const newWorkspace = t('startPage.newWorkspace', 'New workspace')
  const leave = (): void => {
    picked.current = 'task'
    setOpen(false)
  }
  const pick = (row: Worktree | null): void => {
    leave()
    onChange(row)
  }
  const Icon = value !== null && value === main ? House : GitBranch
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="choice-chip"
          size="xs"
          aria-label={t('startPage.where', 'Where: {{place}}', {
            place: value ? nameOf(value) : newWorkspace
          })}
          className="max-w-56"
        >
          <Icon className="size-3.5" />
          <span className="truncate">{value ? nameOf(value) : newWorkspace}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        wheelScroll
        className="w-72"
        onCloseAutoFocus={(event) => {
          if (picked.current) {
            event.preventDefault()
            const page = trigger.current?.closest('[data-start-page]')
            if (picked.current === 'name') {
              page?.querySelector<HTMLElement>('[data-workspace-name-input]')?.focus()
            } else {
              focusStartPageField(page)
            }
            picked.current = null
          }
        }}
      >
        <Command filter={matchDestination} defaultValue={value?.id ?? NEW_WORKSPACE}>
          {others.length > 0 ? (
            <CommandInput
              variant="menu"
              placeholder={t('threads.search', 'Search workspaces…')}
              onValueChange={() => {
                requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }))
              }}
            />
          ) : null}
          <CommandList ref={list}>
            <CommandEmpty>{t('threads.noMatch', 'No matching workspaces')}</CommandEmpty>
            <CommandGroup>
              {main ? (
                <PlaceItem
                  id={main.id}
                  icon={<House className="size-3.5" />}
                  title={nameOf(main)}
                  detail={t('startPage.inFolderHint', 'Work directly in the project folder')}
                  selected={value === main}
                  onSelect={() => pick(main)}
                />
              ) : null}
              <PlaceItem
                id={NEW_WORKSPACE}
                icon={<GitBranch className="size-3.5" />}
                title={newWorkspace}
                detail={
                  isGit
                    ? t(
                        'startPage.newWorkspaceHint',
                        'A git worktree: its own branch and copy of the files'
                      )
                    : t(
                        'startPage.newFolderWorkspaceHint',
                        'Another set of threads and tabs on this folder'
                      )
                }
                selected={value === null}
                onSelect={() => pick(null)}
              />
              {isGit ? (
                <PlaceItem
                  id="from-source"
                  icon={<Link2 className="size-3.5" />}
                  title={t('startPage.fromSource', 'From an issue, PR or branch')}
                  selected={false}
                  onSelect={() => {
                    leave()
                    picked.current = 'name'
                    onBrowseSources()
                  }}
                />
              ) : null}
            </CommandGroup>
            {others.length > 0 ? (
              <CommandGroup heading={t('startPage.existing', 'Existing workspaces')}>
                {others.map((row) => (
                  <PlaceItem
                    key={row.id}
                    id={row.id}
                    icon={<GitBranch className="size-3.5" />}
                    title={nameOf(row)}
                    keywords={[row.branch, row.path]}
                    end={
                      threadCounts.has(getWorktreeHostIdentity(row))
                        ? t('startPage.threadCount', '{{count}} threads', {
                            count: threadCounts.get(getWorktreeHostIdentity(row)) ?? 0,
                            defaultValue_one: '{{count}} thread'
                          })
                        : undefined
                    }
                    selected={value === row}
                    onSelect={() => pick(row)}
                  />
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function PlaceItem({
  id,
  icon,
  title,
  detail,
  end,
  keywords,
  selected,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: string
  detail?: string
  end?: string
  keywords?: string[]
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <CommandItem
      value={id}
      keywords={[title, ...(keywords ?? [])]}
      density="picker"
      className={detail ? undefined : 'min-h-8'}
      onSelect={onSelect}
    >
      <span className="mr-1 flex min-w-0 flex-1 items-center gap-2 [&_svg]:text-muted-foreground">
        {icon}
        <span className="min-w-0 flex-1">
          <span className={cn('block', PICKER_ROW_TITLE_CLASS)}>{title}</span>
          {detail ? (
            <span className={cn('block', PICKER_ROW_SUBTITLE_CLASS, 'whitespace-normal')}>
              {detail}
            </span>
          ) : null}
        </span>
        {end ? <span className="shrink-0 text-2xs text-muted-foreground">{end}</span> : null}
        {selected ? <Check className="size-3.5 shrink-0" /> : null}
      </span>
    </CommandItem>
  )
}
