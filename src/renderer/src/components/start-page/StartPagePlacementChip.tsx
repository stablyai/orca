import { useMemo, useRef, useState, type RefObject } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderCog,
  FolderPlus,
  GitBranch,
  House,
  Search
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
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { focusStartPageField, nameInputOf } from '@/lib/workspace/creation/start-page-field-focus'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import {
  PICKER_ROW_SUBTITLE_CLASS,
  PICKER_ROW_TITLE_CLASS
} from '../new-workspace/type-ahead/type-ahead-combobox-styles'

const NEW_WORKSPACE = 'new-workspace'
const OTHER_WORKSPACES = 'other-workspaces'

/** An issue number, a link or a branch path, rather than a name someone would type. */
const looksLikeSource = (query: string): boolean =>
  /^[#!]|^\d+$|:\/\/|^\S+\/\S+$|^[A-Z][A-Z\d]*-\d+$/i.test(query)

type Picked = 'task' | 'name' | 'options'

const OPTIONS_FIELD = '[data-start-page-options] :is(button[role="combobox"], input, textarea)'

type PlacementActions = {
  onChange: (workspace: Worktree | null) => void
  onName: (name: string) => void
  /** Opens the name row on its search for issues, PRs and branches. */
  onBrowseSources: (query: string) => void
  onOpenOptions: () => void
}

/** The page's "where" choice, and the way to everything else a new workspace can have. */
export function StartPagePlacementChip({
  value,
  lastUsed,
  workspaces,
  isGit,
  ...actions
}: PlacementActions & {
  value: Worktree | null
  lastUsed: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [listsOthers, setListsOthers] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Where typing goes on once the menu has closed.
  const picked = useRef<Picked | null>(null)
  const nameOf = (row: Worktree): string =>
    row.isMainWorktree
      ? t('startPage.projectFolder', 'Project folder')
      : row.displayName.trim() || branchDisplayName(row.branch)
  const label = value ? nameOf(value) : t('startPage.newWorkspace', 'New workspace')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSearch('')
          setListsOthers(false)
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="choice-chip"
          size="xs"
          aria-label={t('startPage.where', 'Where: {{place}}', { place: label })}
          className="max-w-56"
        >
          <PlaceIcon row={value} isGit={isGit} />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        wheelScroll
        className="w-72"
        onEscapeKeyDown={(event) => {
          // One step back at a time: the search, the list of others, then the menu.
          if (search !== '' || listsOthers) {
            event.preventDefault()
            setSearch('')
            setListsOthers(search !== '' && listsOthers)
          }
        }}
        onCloseAutoFocus={(event) => {
          const next = picked.current
          picked.current = null
          if (!next) {
            return
          }
          event.preventDefault()
          const page = trigger.current?.closest('[data-start-page]')
          const field =
            next === 'name'
              ? nameInputOf(page)
              : next === 'options'
                ? page?.querySelector<HTMLElement>(OPTIONS_FIELD)
                : null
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
          lastUsed={lastUsed}
          workspaces={workspaces}
          isGit={isGit}
          search={search}
          onSearch={setSearch}
          listsOthers={listsOthers}
          onListOthers={setListsOthers}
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

/** `row` is null for a new workspace. */
function PlaceIcon({ row, isGit }: { row: Worktree | null; isGit: boolean }): React.JSX.Element {
  const className = 'size-3.5'
  if (row === null) {
    return <FolderPlus className={className} />
  }
  if (row.isMainWorktree) {
    return <House className={className} />
  }
  return isGit ? <GitBranch className={className} /> : <Folder className={className} />
}

function useWorkspaceDetails(
  t: Translate,
  main: Worktree | null,
  lastUsed: Worktree | null,
  isGit: boolean
) {
  const openThreads = useUnifiedThreads((state) => state.threads)
  const threadCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { worktree } of openThreads) {
      const key = getWorktreeHostIdentity(worktree)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [openThreads])
  const countOf = (row: Worktree): string | undefined => {
    const count = threadCounts.get(getWorktreeHostIdentity(row))
    return count
      ? t('startPage.threadCount', '{{count}} threads', {
          count,
          defaultValue_one: '{{count}} thread'
        })
      : undefined
  }
  const detailOf = (row: Worktree): string =>
    [
      row === lastUsed ? t('startPage.lastUsed', 'Last used') : undefined,
      row === main
        ? isGit && row.branch
          ? t('startPage.onBranch', 'On {{branch}}', { branch: branchDisplayName(row.branch) })
          : t('startPage.inFolderHint', 'Work directly in the project folder')
        : countOf(row)
    ]
      .filter(Boolean)
      .join(' · ')
  return { countOf, detailOf }
}

function PlacementMenu({
  value,
  lastUsed,
  workspaces,
  isGit,
  search,
  onSearch,
  listsOthers,
  onListOthers,
  nameOf,
  leaveFor,
  onChange,
  onName,
  onBrowseSources,
  onOpenOptions
}: PlacementActions & {
  value: Worktree | null
  lastUsed: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  search: string
  onSearch: (search: string) => void
  listsOthers: boolean
  onListOthers: (listsOthers: boolean) => void
  nameOf: (row: Worktree) => string
  leaveFor: (next: Picked) => void
}): React.JSX.Element {
  const t = useTranslate()
  const list = useRef<HTMLDivElement>(null)
  const [highlighted, setHighlighted] = useState(value?.id ?? NEW_WORKSPACE)
  const [composing, setComposing] = useState(false)
  const query = search.trim()
  const main = workspaces.find((row) => row.isMainWorktree) ?? null
  // The choice made, the last one used and the project folder, each once.
  const near = [value, lastUsed].filter(
    (row, index, rows): row is Worktree =>
      row !== null && row !== main && rows.indexOf(row) === index
  )
  const others = workspaces.filter((row) => row !== main && !near.includes(row))
  const { countOf, detailOf } = useWorkspaceDetails(t, main, lastUsed, isGit)
  const place = (row: Worktree, style: 'detailed' | 'plain'): React.JSX.Element => (
    <PlaceItem
      key={row.id}
      id={row.id}
      icon={<PlaceIcon row={row} isGit={isGit} />}
      title={nameOf(row)}
      detail={style === 'detailed' || row === main ? detailOf(row) : undefined}
      end={style === 'plain' && row !== main ? countOf(row) : undefined}
      selected={value === row}
      onSelect={() => {
        leaveFor('task')
        onChange(row)
      }}
    />
  )
  const fresh = (
    <PlaceItem
      key={NEW_WORKSPACE}
      id={NEW_WORKSPACE}
      icon={<FolderPlus className="size-3.5" />}
      title={t('startPage.newWorkspace', 'New workspace')}
      detail={
        isGit
          ? t('startPage.newWorkspaceDetail', 'Its own branch and copy of the files')
          : t('startPage.newFolderWorkspaceHint', 'Another set of threads and tabs on this folder')
      }
      selected={value === null}
      onSelect={() => {
        leaveFor('task')
        onChange(null)
      }}
    />
  )
  const folder = main ? place(main, 'detailed') : null
  const showOthers = (next: boolean): void => {
    onListOthers(next)
    setHighlighted(next ? (others[0]?.id ?? '') : OTHER_WORKSPACES)
  }
  return (
    // Filtered here: what a search can start comes after the workspaces it finds.
    <Command
      shouldFilter={false}
      value={highlighted}
      onValueChange={setHighlighted}
      className="relative"
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onKeyDownCapture={(event) => {
        if (search !== '' || isImeOwnedKeyboardEvent(event)) {
          return
        }
        if (event.key === 'ArrowRight' && !listsOthers && highlighted === OTHER_WORKSPACES) {
          event.preventDefault()
          showOthers(true)
        } else if (event.key === 'ArrowLeft' && listsOthers) {
          event.preventDefault()
          showOthers(false)
        }
      }}
    >
      {listsOthers && query === '' ? (
        <Button
          type="button"
          variant="ghost"
          size="menu-row"
          tabIndex={-1}
          className="m-1 mb-0"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => showOthers(false)}
        >
          <ChevronLeft className="size-3.5 text-muted-foreground" />
          {t('startPage.otherWorkspaces', 'Other workspaces')}
        </Button>
      ) : null}
      <CommandInput
        variant={!listsOthers && search === '' && !composing ? 'visuallyHidden' : 'menu'}
        value={search}
        placeholder={
          isGit
            ? t('startPage.whereSearch', 'Workspace, #1234, branch or new name')
            : t('startPage.whereSearchFolder', 'Workspace, #1234 or new name')
        }
        // Always there and focused, so typing in any language finds it; seen once it is used.
        onValueChange={(next) => {
          onSearch(next)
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
            .map(({ row }) => place(row, 'plain'))}
          isGit={isGit}
          onName={() => {
            leaveFor('task')
            onName(query)
          }}
          onFind={() => {
            leaveFor('name')
            onBrowseSources(query)
          }}
        />
      ) : listsOthers ? (
        <CommandList ref={list} className="max-h-72">
          <CommandGroup>{others.map((row) => place(row, 'plain'))}</CommandGroup>
        </CommandList>
      ) : (
        <CommandList className="max-h-none">
          <CommandGroup>
            {near.map((row) => place(row, 'detailed'))}
            {/* Last used, the project folder comes first, as any other would. */}
            {main !== null && main === lastUsed ? [folder, fresh] : [fresh, folder]}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup>
            {others.length > 0 ? (
              <PlaceItem
                id={OTHER_WORKSPACES}
                icon={isGit ? <GitBranch className="size-3.5" /> : <Folder className="size-3.5" />}
                title={t('startPage.otherWorkspaces', 'Other workspaces')}
                opensMore
                onSelect={() => showOthers(true)}
              />
            ) : null}
            <PlaceItem
              id="options"
              icon={<FolderCog className="size-3.5" />}
              title={t('startPage.newWorkspaceOptions', 'New workspace options')}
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
  isGit,
  onName,
  onFind
}: {
  list: RefObject<HTMLDivElement | null>
  query: string
  places: React.JSX.Element[]
  isGit: boolean
  onName: () => void
  onFind: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = (
    <PlaceItem
      key="name"
      id="name"
      icon={<FolderPlus className="size-3.5" />}
      title={t('startPage.namedPlace', '{{place}} “{{name}}”', {
        place: t('startPage.newWorkspace', 'New workspace'),
        name: query
      })}
      onSelect={onName}
    />
  )
  const find = (
    <PlaceItem
      key="find"
      id="find"
      icon={<Search className="size-3.5" />}
      title={
        isGit
          ? t('startPage.findSource', 'Find “{{query}}” in issues, PRs and branches', { query })
          : t('startPage.findIssue', 'Find “{{query}}” in issues', { query })
      }
      onSelect={onFind}
    />
  )
  return (
    <CommandList ref={list}>
      <CommandGroup>
        {looksLikeSource(query) ? [find, ...places, name] : [...places, name, find]}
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
  selected = false,
  opensMore = false,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: string
  detail?: string
  end?: string
  selected?: boolean
  opensMore?: boolean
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
            <span className={cn('block truncate', PICKER_ROW_SUBTITLE_CLASS)}>{detail}</span>
          ) : null}
        </span>
        {end ? <span className="shrink-0 text-2xs text-muted-foreground">{end}</span> : null}
        {selected ? <Check className="size-3.5 shrink-0" /> : null}
        {opensMore ? <ChevronRight className="size-3.5 shrink-0" /> : null}
      </span>
    </CommandItem>
  )
}
