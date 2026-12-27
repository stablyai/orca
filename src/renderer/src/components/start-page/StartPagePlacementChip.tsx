import { useMemo, useRef, useState, type RefObject } from 'react'
import {
  Check,
  ChevronDown,
  FolderPlus,
  GitBranch,
  House,
  Monitor,
  Search,
  SlidersHorizontal
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { branchDisplayName } from '@/components/sidebar/workspace-card/identity/worktree-branch-display'
import { matchDestination } from '@/components/sidebar/threads/ThreadDestinationPicker'
import { useUnifiedThreads } from '@/components/sidebar/threads/unified/unified-threads-store'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { focusStartPageField, nameInputOf } from './start-page-focus'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import {
  PICKER_ROW_SUBTITLE_CLASS,
  PICKER_ROW_TITLE_CLASS
} from '../new-workspace/type-ahead/type-ahead-combobox-styles'

const NEW_WORKSPACE = 'new-workspace'

/** An issue number, a link or a branch path, rather than a name someone would type. */
const looksLikeSource = (query: string): boolean =>
  /^[#!]|^\d+$|:\/\/|^\S+\/\S+$|^[A-Z][A-Z\d]*-\d+$/i.test(query)

type Picked = 'task' | 'name' | 'host' | 'options'

const FIELD_AFTER: Record<Exclude<Picked, 'task' | 'name'>, string> = {
  host: 'input[data-run-target-combobox-root]',
  options: '[data-start-page-options] :is(button[role="combobox"], input, textarea)'
}

type PlacementActions = {
  onChange: (workspace: Worktree | null) => void
  onName: (name: string) => void
  /** Opens the name row on its search for issues, PRs and branches. */
  onBrowseSources: (query: string) => void
  /** Absent where the project runs on this machine only. */
  onChooseHost: (() => void) | undefined
  onOpenOptions: () => void
}

/** The page's "where" choice, and the way to everything else a new workspace can have. */
export function StartPagePlacementChip({
  value,
  workspaces,
  isGit,
  namesWorktree,
  ...actions
}: PlacementActions & {
  value: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  /** Calls a new git workspace what it is, as New already said it starts a chat. */
  namesWorktree: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Where typing goes on once the menu has closed.
  const picked = useRef<Picked | null>(null)
  const main = workspaces.find((row) => row.isMainWorktree) ?? null
  const nameOf = (row: Worktree): string =>
    row === main
      ? isGit && row.branch
        ? t('startPage.onBranch', 'On {{branch}}', { branch: branchDisplayName(row.branch) })
        : t('startPage.inFolder', 'In the folder')
      : row.displayName.trim() || branchDisplayName(row.branch)
  const newWorkspace =
    isGit && namesWorktree
      ? t('startPage.newWorktree', 'New worktree')
      : t('startPage.newWorkspace', 'New workspace')
  const Icon = value === null ? FolderPlus : value === main ? House : GitBranch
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
          const next = picked.current
          picked.current = null
          if (!next) {
            return
          }
          event.preventDefault()
          const page = trigger.current?.closest('[data-start-page]')
          const field =
            next === 'task'
              ? null
              : next === 'name'
                ? nameInputOf(page)
                : page?.querySelector<HTMLElement>(FIELD_AFTER[next])
          if (field) {
            field.focus()
          } else {
            focusStartPageField(page)
          }
        }}
      >
        <PlacementMenu
          {...actions}
          value={value}
          main={main}
          workspaces={workspaces}
          isGit={isGit}
          newWorkspace={newWorkspace}
          newWorktree={isGit && namesWorktree}
          nameOf={nameOf}
          leaveFor={(next) => {
            picked.current = next
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** Mounted with the menu, so each opening starts without a search. */
function PlacementMenu({
  value,
  main,
  workspaces,
  isGit,
  newWorkspace,
  newWorktree,
  nameOf,
  leaveFor,
  onChange,
  onName,
  onBrowseSources,
  onChooseHost,
  onOpenOptions
}: PlacementActions & {
  value: Worktree | null
  main: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  newWorkspace: string
  newWorktree: boolean
  nameOf: (row: Worktree) => string
  leaveFor: (next: Picked) => void
}): React.JSX.Element {
  const t = useTranslate()
  const list = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const query = search.trim()
  const openThreads = useUnifiedThreads((state) => state.threads)
  const threadCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { worktree } of openThreads) {
      const key = getWorktreeHostIdentity(worktree)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [openThreads])
  const pick = (row: Worktree | null): void => {
    leaveFor('task')
    onChange(row)
  }
  const place = (row: Worktree): React.JSX.Element => {
    const count = threadCounts.get(getWorktreeHostIdentity(row))
    return (
      <PlaceItem
        key={row.id}
        id={row.id}
        icon={row === main ? <House className="size-3.5" /> : <GitBranch className="size-3.5" />}
        title={nameOf(row)}
        detail={
          row === main && !query
            ? t('startPage.inFolderHint', 'Work directly in the project folder')
            : undefined
        }
        end={
          count && row !== main
            ? t('startPage.threadCount', '{{count}} threads', {
                count,
                defaultValue_one: '{{count}} thread'
              })
            : undefined
        }
        selected={value === row}
        onSelect={() => pick(row)}
      />
    )
  }
  return (
    // Filtered here: what a search can start comes after the workspaces it finds.
    <Command shouldFilter={false} defaultValue={value?.id ?? NEW_WORKSPACE}>
      <CommandInput
        variant="menu"
        value={search}
        placeholder={
          isGit
            ? t('startPage.whereSearch', 'Workspace, #1234, branch or new name')
            : t('startPage.whereSearchFolder', 'Workspace or new name')
        }
        onValueChange={(next) => {
          setSearch(next)
          requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }))
        }}
      />
      {query ? (
        <SearchResults
          list={list}
          query={query}
          places={workspaces
            .map((row) => ({
              row,
              score: matchDestination(row.id, query, [nameOf(row), row.branch, row.path])
            }))
            .filter(({ score }) => score > 0)
            .toSorted((a, b) => b.score - a.score)
            .map(({ row }) => place(row))}
          newWorkspace={newWorkspace}
          onName={() => {
            leaveFor('task')
            onName(query)
          }}
          onFind={
            isGit
              ? () => {
                  leaveFor('name')
                  onBrowseSources(query)
                }
              : undefined
          }
        />
      ) : (
        <CommandList className="max-h-none overflow-visible">
          <div ref={list} className="scrollbar-sleek max-h-64 overflow-y-auto">
            <CommandGroup>
              <PlaceItem
                id={NEW_WORKSPACE}
                icon={<FolderPlus className="size-3.5" />}
                title={newWorkspace}
                detail={
                  newWorktree
                    ? t('startPage.newWorktreeHint', 'Its own branch and copy of the files')
                    : isGit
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
              {main ? place(main) : null}
            </CommandGroup>
            {workspaces.some((row) => row !== main) ? (
              <CommandGroup heading={t('startPage.existing', 'Existing workspaces')}>
                {workspaces.filter((row) => row !== main).map(place)}
              </CommandGroup>
            ) : null}
          </div>
          <CommandSeparator />
          {/* Below the scrolling part, so many workspaces never push these away. */}
          <CommandGroup>
            {onChooseHost ? (
              <PlaceItem
                id="run-on"
                icon={<Monitor className="size-3.5" />}
                title={t('startPage.runElsewhere', 'Run on another machine')}
                selected={false}
                onSelect={() => {
                  leaveFor('host')
                  onChooseHost()
                }}
              />
            ) : null}
            <PlaceItem
              id="options"
              icon={<SlidersHorizontal className="size-3.5" />}
              title={t('startPage.options', 'Options')}
              selected={false}
              onSelect={() => {
                leaveFor('options')
                onOpenOptions()
              }}
            />
          </CommandGroup>
        </CommandList>
      )}
    </Command>
  )
}

function SearchResults({
  list,
  query,
  places,
  newWorkspace,
  onName,
  onFind
}: {
  list: RefObject<HTMLDivElement | null>
  query: string
  places: React.JSX.Element[]
  newWorkspace: string
  onName: () => void
  onFind: (() => void) | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const name = (
    <PlaceItem
      key="name"
      id="name"
      icon={<FolderPlus className="size-3.5" />}
      title={t('startPage.namedPlace', '{{place}} “{{name}}”', {
        place: newWorkspace,
        name: query
      })}
      selected={false}
      onSelect={onName}
    />
  )
  const find = onFind ? (
    <PlaceItem
      key="find"
      id="find"
      icon={<Search className="size-3.5" />}
      title={t('startPage.findSource', 'Find “{{query}}” in issues, PRs and branches', { query })}
      selected={false}
      onSelect={onFind}
    />
  ) : null
  return (
    <CommandList ref={list}>
      <CommandGroup>
        {find && looksLikeSource(query) ? [find, ...places, name] : [...places, name, find]}
      </CommandGroup>
    </CommandList>
  )
}

function PlaceItem({
  id,
  icon,
  title,
  detail,
  end,
  selected,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: string
  detail?: string
  end?: string
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <CommandItem
      value={id}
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
