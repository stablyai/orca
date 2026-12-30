import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Folder,
  FolderPlus,
  GitBranch,
  History,
  House,
  Search,
  Settings2
} from 'lucide-react'
import { VirtualizedList, VIRTUALIZED_LIST_MIN_ROWS } from '@/components/ui/virtualized-list'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator
} from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { branchDisplayName } from '@/components/sidebar/workspace-card/identity/worktree-branch-display'
import { matchDestination } from '@/components/sidebar/threads/ThreadDestinationPicker'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import type { ChatStart } from './StartPageDefaultPlaceQuestion'

const placeKey = (row: Worktree) => row.id
const NEW_WORKSPACE = 'new-workspace'
const LAST_WORKSPACE = 'last-workspace'
// matchDestination scores a name or branch that contains the words at least this high.
const WORDS_MATCH = 0.6

/** An issue number, a link or a branch path, rather than a name someone would type. */
const looksLikeSource = (query: string): boolean =>
  /^[#!]|^\d+$|:\/\/|^\S+\/\S+$|^[A-Z][A-Z\d]*-\d+$/i.test(query)

export type PlacementLeave = 'task' | 'sources'

export type PlacementActions = {
  projectGroup?: boolean
  /** The workspace the user was in last, or null where the project has none. */
  readLastUsed: () => Worktree | null
  /** `startIn` is set where the row could be every new chat's place. */
  onChange: (workspace: Worktree | null, startIn?: ChatStart) => void
  onName: (name: string) => void
  /** Opens the page's search for issues, PRs and branches. */
  onBrowseSources: (query: string) => void
  onOpenOptions: () => void
}

/** `row` is null for a new workspace. */
export function placeName(row: Worktree | null, isGit: boolean, t: Translate): string {
  if (row === null) {
    return t('startPage.newWorkspace', 'New workspace')
  }
  if (row.isMainWorktree) {
    return isGit
      ? t('startPage.mainCheckout', 'Main checkout')
      : t('startPage.projectFolder', 'Project folder')
  }
  return row.displayName.trim() || branchDisplayName(row.branch)
}

/** The branch that tells the place apart: a new workspace's base, or what the main checkout is on. */
export function placeBranch(
  row: Worktree | null,
  isGit: boolean,
  base: string | undefined
): string | undefined {
  if (row === null) {
    return base && branchDisplayName(base)
  }
  return isGit && row.isMainWorktree ? branchDisplayName(row.branch) || undefined : undefined
}

/** `row` is null for a new workspace. */
export function PlaceIcon({
  row,
  isGit
}: {
  row: Worktree | null
  isGit: boolean
}): React.JSX.Element {
  const className = 'size-3.5'
  if (row === null) {
    return <FolderPlus className={className} />
  }
  if (row.isMainWorktree) {
    return <House className={className} />
  }
  return isGit ? <GitBranch className={className} /> : <Folder className={className} />
}

const placeActivityKey = (
  row: Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>
): string =>
  `${row.id}\0${parseExecutionHostId(row.hostId)?.id ?? LOCAL_EXECUTION_HOST_ID}\0${row.runtimeOwnerEnvironmentId?.trim() ?? ''}`

/** By when the user was last there; what agents did in others does not count. */
function recentPlaces(workspaces: readonly Worktree[], value: Worktree | null): Worktree[] {
  const { lastVisitedAtByWorktreeId, worktreesByRepo } = useAppStore.getState()
  const repoId = workspaces[0]?.repoId
  // The page's own rows leave activity out, so it is read as the list opens.
  const activeAt = new Map(
    (repoId ? (worktreesByRepo[repoId] ?? []) : []).map((row) => [
      placeActivityKey(row),
      row.lastActivityAt
    ])
  )
  const usedAt = (row: Worktree): number =>
    getWorktreeVisitTimestamp(lastVisitedAtByWorktreeId, row) ??
    activeAt.get(placeActivityKey(row)) ??
    row.lastActivityAt
  return workspaces
    .filter((row) => !row.isMainWorktree)
    .toSorted((a, b) => Number(b === value) - Number(a === value) || usedAt(b) - usedAt(a))
}

// oxlint-disable-next-line max-lines-per-function -- one menu whose rows share its search and keyboard state.
export function StartPagePlacementMenu({
  value,
  workspaces,
  isGit,
  projectGroup,
  readLastUsed,
  hasOptions,
  search,
  onSearch,
  leaveFor,
  onChange,
  onName,
  onBrowseSources,
  onOpenOptions
}: PlacementActions & {
  value: Worktree | null
  workspaces: readonly Worktree[]
  isGit: boolean
  hasOptions: boolean
  search: string
  onSearch: (search: string) => void
  leaveFor: (next: PlacementLeave) => void
}): React.JSX.Element {
  const t = useTranslate()
  const root = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const [highlighted, setHighlighted] = useState(value?.id ?? NEW_WORKSPACE)
  // Taken once, so background work can't move rows under the pointer.
  const [recentIds] = useState(() => recentPlaces(workspaces, value).map(placeKey))
  const [lastId] = useState(() => readLastUsed()?.id)
  const { recent, lastUsed } = useMemo(() => {
    const available = new Map(workspaces.map((row) => [row.id, row]))
    return {
      recent: recentIds.flatMap((id) => available.get(id) ?? []),
      lastUsed: lastId ? available.get(lastId) : undefined
    }
  }, [recentIds, lastId, workspaces])
  const query = search.trim()
  const main = workspaces.find((row) => row.isMainWorktree) ?? null

  const choose = (row: Worktree | null, startIn?: ChatStart): void => {
    leaveFor('task')
    onChange(row, startIn)
  }
  const place = (row: Worktree | null): React.JSX.Element => {
    const name = placeName(row, isGit, t)
    const branch = row && isGit && row.branch ? branchDisplayName(row.branch) : undefined
    // Says why a search found it.
    const isFoundByBranch =
      branch?.toLowerCase().includes(query.toLowerCase()) &&
      !name.toLowerCase().includes(query.toLowerCase())
    return (
      <PlaceItem
        key={row?.id ?? NEW_WORKSPACE}
        id={row?.id ?? NEW_WORKSPACE}
        icon={<PlaceIcon row={row} isGit={isGit} />}
        title={row ? <PlaceTitle title={name} /> : name}
        detail={row?.isMainWorktree || isFoundByBranch ? branch : undefined}
        emphasis={row === null}
        // Something to make rather than a place to be in; the chip says when it is the choice.
        selected={row !== null && value === row}
        reserveSettings={row === null}
        onSelect={() => choose(row, row || !workspaces.length ? undefined : 'new')}
      />
    )
  }

  const { matches, sourceFirst } = useMemo(() => {
    if (!query) {
      return { matches: recent, sourceFirst: false }
    }
    const found = [...(main ? [main] : []), ...recent]
      .map((row) => ({
        row,
        score: matchDestination(row.id, query, [placeName(row, isGit, t), row.branch, row.path])
      }))
      .filter(({ score }) => score > 0)
      .toSorted((a, b) => b.score - a.score)
    const isOpenBranch = /^[^:]+\//.test(query) && (found[0]?.score ?? 0) >= WORDS_MATCH
    return {
      matches: found.map(({ row }) => row),
      sourceFirst: looksLikeSource(query) && !isOpenBranch
    }
  }, [main, recent, query, isGit, t])
  const places = (
    <VirtualizedList
      rows={matches}
      getRowKey={placeKey}
      renderRow={place}
      scrollElement={list}
      activeRowKey={highlighted}
      revealActiveRowOnKeyChangeOnly
      revealActiveRowOnMount={false}
      estimateRowHeightPx={32}
    />
  )
  const navigation = useMemo(() => {
    if (matches.length < VIRTUALIZED_LIST_MIN_ROWS) {
      return null
    }
    const ids = matches.map(placeKey)
    if (!query) {
      return [
        NEW_WORKSPACE,
        ...(lastUsed ? [LAST_WORKSPACE] : []),
        ...(main ? [main.id] : []),
        ...ids
      ]
    }
    return sourceFirst ? ['find', ...ids, 'name'] : [...ids, 'name', 'find']
  }, [matches, lastUsed, main, query, sourceFirst])
  // cmdk also picks its first mounted item then; as the active row, the top match is that item.
  const [highlightedFor, setHighlightedFor] = useState(search)
  if (highlightedFor !== search || (navigation && !navigation.includes(highlighted))) {
    setHighlightedFor(search)
    setHighlighted(
      !query ? NEW_WORKSPACE : sourceFirst ? 'find' : matches.length ? placeKey(matches[0]) : 'name'
    )
  }
  // cmdk goes to its first item when the highlighted row leaves the window before the next one is
  // scrolled to. It reads `value` only as that changes, so taking it back needs a render without it.
  const [reasserts, setReasserts] = useState(false)
  const pointing = useRef(false)
  useLayoutEffect(() => {
    if (reasserts) {
      setReasserts(false)
    }
  }, [reasserts])
  const results = (): React.JSX.Element => {
    const name = (
      <PlaceItem
        key="name"
        id="name"
        icon={<FolderPlus className="size-3.5" />}
        title={t('startPage.namedPlace', '{{place}} “{{name}}”', {
          place: placeName(null, isGit, t),
          name: query
        })}
        onSelect={() => {
          leaveFor('task')
          onName(query)
        }}
      />
    )
    const find = (
      <PlaceItem
        key="find"
        id="find"
        icon={<Search className="size-3.5" />}
        title={
          isGit
            ? projectGroup
              ? t('startPage.findGroupSource', 'Search issues and PRs')
              : t('startPage.findSource', 'Search issues, PRs and branches')
            : t('startPage.findIssue', 'Search issues')
        }
        onSelect={() => {
          leaveFor('sources')
          onBrowseSources(query)
        }}
      />
    )
    return (
      <>
        {sourceFirst && find}
        {places}
        {name}
        {!sourceFirst && find}
      </>
    )
  }

  return (
    // Filtered here: what a search can start comes after the workspaces it finds.
    <Command
      ref={root}
      shouldFilter={false}
      value={reasserts ? undefined : highlighted}
      onValueChange={(next) => {
        if (!navigation || pointing.current) {
          setHighlighted(next)
        } else if (next !== highlighted) {
          setReasserts(true)
        }
      }}
      onPointerMoveCapture={() => {
        pointing.current = true
      }}
      onPointerMove={() => {
        pointing.current = false
      }}
      surface="menu"
      onKeyDownCapture={(event) => {
        // cmdk can only navigate mounted items; include offscreen destinations.
        if (navigation && !isImeOwnedKeyboardEvent(event) && !isCommandInputCaretKey(event)) {
          const { key, ctrlKey } = event
          const down = key === 'ArrowDown' || (ctrlKey && (key === 'j' || key === 'n'))
          const up = key === 'ArrowUp' || (ctrlKey && (key === 'k' || key === 'p'))
          if (down || up || key === 'Home' || key === 'End') {
            event.preventDefault()
            const index = navigation.indexOf(highlighted)
            const last = navigation.length - 1
            const next =
              key === 'Home' || (event.metaKey && up)
                ? 0
                : key === 'End' || (event.metaKey && down)
                  ? last
                  : Math.max(0, Math.min(last, index + (down ? 1 : -1)))
            const id = navigation[next]
            setHighlighted(id)
            if (
              id === NEW_WORKSPACE ||
              id === LAST_WORKSPACE ||
              (!query && id === main?.id) ||
              id === 'name' ||
              id === 'find'
            ) {
              list
                ?.querySelector<HTMLElement>(`[cmdk-item][data-value="${CSS.escape(id)}"]`)
                ?.scrollIntoView({ block: 'nearest' })
            }
            return
          }
        }
        if (
          event.key === 'ArrowRight' &&
          highlighted === NEW_WORKSPACE &&
          search === '' &&
          !isImeOwnedKeyboardEvent(event)
        ) {
          event.preventDefault()
          onOpenOptions()
        }
      }}
    >
      <CommandInput
        variant="search"
        iconClassName="mr-2.5"
        value={search}
        placeholder={t('startPage.whereSearch', 'Search workspaces')}
        onValueChange={(next) => {
          // Above the chip, a list that got shorter would move the field, or flip under the chip.
          const popover = root.current?.closest<HTMLElement>('[data-side="top"]')
          if (popover) {
            popover.style.minHeight = `${popover.offsetHeight}px`
          }
          list?.scrollTo({ top: 0 })
          onSearch(next)
        }}
      />
      <CommandList
        ref={setList}
        animateHeight
        // Bound the first virtualized render before Radix publishes the available height.
        className="max-h-[min(21.875rem,calc(var(--radix-popover-content-available-height,100vh)-2.5rem))] scroll-py-1.5"
      >
        {query ? (
          <CommandGroup variant="search">{results()}</CommandGroup>
        ) : (
          <>
            <CommandGroup variant="search">
              <div className="relative">
                {place(null)}
                <OptionsButton hasOptions={hasOptions} onClick={onOpenOptions} />
              </div>
              {lastUsed ? (
                <PlaceItem
                  id={LAST_WORKSPACE}
                  icon={<History className="size-3.5" />}
                  title={t('settings.unifiedSidebar.lastWorkspace', 'Last workspace')}
                  detail={placeName(lastUsed, isGit, t)}
                  onSelect={() => choose(lastUsed, 'last')}
                />
              ) : null}
              {main ? place(main) : null}
            </CommandGroup>
            {recent.length > 0 ? (
              <>
                <CommandSeparator className="mx-0 mb-1.5" />
                <CommandGroup variant="search">
                  {/* Not `heading`: cmdk scrolls to it when a windowed row is hovered. */}
                  <div className="px-2 pt-1.5 pb-1 text-2xs font-medium text-muted-foreground">
                    {t('startPage.recentPlaces', 'Recent')}
                  </div>
                  {places}
                </CommandGroup>
              </>
            ) : null}
          </>
        )}
      </CommandList>
    </Command>
  )
}

/** On the row it is about; Tab or the right arrow reaches it from the search. */
function OptionsButton({
  hasOptions,
  onClick
}: {
  hasOptions: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('startPage.newWorkspaceOptions', 'New workspace options')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          className="absolute top-1 right-1"
          onKeyDown={(event) => {
            // The list would take it as a pick of its highlighted row.
            if (event.key === 'Enter') {
              event.stopPropagation()
            }
          }}
          onClick={onClick}
        >
          <Settings2 className="size-3.5" />
          {hasOptions ? (
            <span className="absolute top-0.5 right-0.5 size-1 rounded-full bg-current" />
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Steps back the owner that branch names share, so the part that differs stands out. */
function PlaceTitle({ title }: { title: string }): React.JSX.Element {
  const leafAt = /^\S+\/[^\s/]+$/.test(title) ? title.lastIndexOf('/') + 1 : 0
  return (
    <>
      {leafAt > 0 ? <span className="text-muted-foreground">{title.slice(0, leafAt)}</span> : null}
      {title.slice(leafAt)}
    </>
  )
}

function PlaceItem({
  id,
  icon,
  title,
  detail,
  emphasis = false,
  selected = false,
  reserveSettings,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: React.ReactNode
  detail?: string
  emphasis?: boolean
  selected?: boolean
  reserveSettings?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <CommandItem value={id} selection="subtle" density="search" onSelect={onSelect}>
      <span className={emphasis ? undefined : 'text-muted-foreground'}>{icon}</span>
      <span className={cn('flex min-w-0 flex-1 gap-1.5', reserveSettings && 'mr-7')}>
        <span className={cn('max-w-full shrink-0 truncate', emphasis && 'font-medium')}>
          {title}
        </span>
        {detail ? (
          <span className="ml-auto min-w-0 truncate text-xs leading-4 text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {selected ? <Check className="size-3.5 text-muted-foreground" /> : null}
    </CommandItem>
  )
}
