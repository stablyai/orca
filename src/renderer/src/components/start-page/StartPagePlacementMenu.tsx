import { useRef, useState } from 'react'
import { Check, Folder, FolderPlus, GitBranch, House, Search, Settings2 } from 'lucide-react'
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
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { useAppStore } from '@/store'
import type { Worktree } from '#shared/worktree/types'

const NEW_WORKSPACE = 'new-workspace'
// matchDestination scores a name or branch that contains the words at least this high.
const WORDS_MATCH = 0.6

/** An issue number, a link or a branch path, rather than a name someone would type. */
const looksLikeSource = (query: string): boolean =>
  /^[#!]|^\d+$|:\/\/|^\S+\/\S+$|^[A-Z][A-Z\d]*-\d+$/i.test(query)

export type PlacementLeave = 'task' | 'sources'

export type PlacementActions = {
  onChange: (workspace: Worktree | null) => void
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
    return base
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

/** By when the user was last there; what agents did in others does not count. */
function recentPlaces(workspaces: readonly Worktree[], value: Worktree | null): Worktree[] {
  const { lastVisitedAtByWorktreeId } = useAppStore.getState()
  const usedAt = (row: Worktree): number =>
    getWorktreeVisitTimestamp(lastVisitedAtByWorktreeId, row) ?? row.lastActivityAt
  return workspaces
    .filter((row) => !row.isMainWorktree)
    .toSorted((a, b) => Number(b === value) - Number(a === value) || usedAt(b) - usedAt(a))
}

export function StartPagePlacementMenu({
  value,
  workspaces,
  isGit,
  base,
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
  /** The branch a new workspace would start from, where the user chose one. */
  base: string | undefined
  hasOptions: boolean
  search: string
  onSearch: (search: string) => void
  leaveFor: (next: PlacementLeave) => void
}): React.JSX.Element {
  const t = useTranslate()
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [highlighted, setHighlighted] = useState(value?.id ?? NEW_WORKSPACE)
  // Taken once, so background work can't move rows under the pointer.
  const [recent] = useState(() => recentPlaces(workspaces, value))
  const query = search.trim()
  const main = workspaces.find((row) => row.isMainWorktree) ?? null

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
        title={name}
        detail={placeBranch(row, isGit, base) ?? (isFoundByBranch ? branch : undefined)}
        // Something to make rather than a place to be in; the chip says when it is the choice.
        selected={row !== null && value === row}
        reserveSettings={row === null}
        onSelect={() => {
          leaveFor('task')
          onChange(row)
        }}
      />
    )
  }

  const results = (): React.JSX.Element[] => {
    const found = [...(main ? [main] : []), ...recent]
      .map((row) => ({
        row,
        score: matchDestination(row.id, query, [placeName(row, isGit, t), row.branch, row.path])
      }))
      .filter(({ score }) => score > 0)
      .toSorted((a, b) => b.score - a.score)
    const places = found.map(({ row }) => place(row))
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
            ? t('startPage.findSource', 'Search issues, PRs and branches')
            : t('startPage.findIssue', 'Search issues')
        }
        onSelect={() => {
          leaveFor('sources')
          onBrowseSources(query)
        }}
      />
    )
    // A branch path can be one that has a workspace already.
    const isOpenBranch = /^[^:]+\//.test(query) && (found[0]?.score ?? 0) >= WORDS_MATCH
    return looksLikeSource(query) && !isOpenBranch
      ? [find, ...places, name]
      : [...places, name, find]
  }

  return (
    // Filtered here: what a search can start comes after the workspaces it finds.
    <Command
      ref={root}
      shouldFilter={false}
      value={highlighted}
      onValueChange={setHighlighted}
      surface="menu"
      onKeyDownCapture={(event) => {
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
          onSearch(next)
          requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }))
        }}
      />
      <CommandList
        ref={list}
        animateHeight
        // Ends halfway through a row, which shows that there are more.
        className="max-h-[min(20.25rem,calc(var(--radix-popover-content-available-height)-2.5rem))] scroll-py-1.5"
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
              {main ? place(main) : null}
            </CommandGroup>
            {recent.length > 0 ? (
              <>
                <CommandSeparator className="mx-0 mb-1.5" />
                <CommandGroup variant="search">{recent.map(place)}</CommandGroup>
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

function PlaceItem({
  id,
  icon,
  title,
  detail,
  selected = false,
  reserveSettings,
  onSelect
}: {
  id: string
  icon: React.ReactNode
  title: string
  detail?: string
  selected?: boolean
  reserveSettings?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <CommandItem value={id} selection="subtle" density="search" onSelect={onSelect}>
      <span className="text-muted-foreground">{icon}</span>
      <span className={cn('flex min-w-0 flex-1 gap-1.5', reserveSettings && 'mr-7')}>
        <span className="max-w-full shrink-0 truncate">{title}</span>
        {detail ? <span className="min-w-0 truncate text-muted-foreground">{detail}</span> : null}
      </span>
      {selected ? <Check className="size-3.5 text-muted-foreground" /> : null}
    </CommandItem>
  )
}
