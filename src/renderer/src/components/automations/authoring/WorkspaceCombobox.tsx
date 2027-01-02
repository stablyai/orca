import React from 'react'
import { useFieldError } from '@/components/ui/field-error'
import { Check, ChevronsUpDown, Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandList, CommandOption } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  getWindowedCommandNavigation,
  useCommandInputActiveDescendant
} from '@/lib/list-interaction/windowed-command-navigation'
import { useWindowedCommandVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import type { Worktree } from '#shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'
import {
  filterWorkspaceComboboxOptions,
  sharedWorkspaceNames,
  shownWorkspaceBranch
} from './automation-picker-search'

// Fixed heights match the line and padding of each CommandOption density.
const WORKSPACE_OPTION_HEIGHT = 32
const MENU_OPTION_HEIGHT = 26
const WORKSPACE_OPTION_OVERSCAN = 8
// Why: matches `max-h-72`; seeds the first paint before the popover measures.
const WORKSPACE_LIST_MAX_HEIGHT = 288

function WorkspaceName({
  worktree,
  sharedNames
}: {
  worktree: Worktree
  sharedNames: ReadonlySet<string>
}): React.JSX.Element {
  const branch = shownWorkspaceBranch(worktree, sharedNames)
  return (
    <>
      {worktree.displayName}
      {branch ? <span className="text-muted-foreground"> · {branch}</span> : null}
    </>
  )
}

export function WorkspaceComboboxList({
  worktrees,
  sharedNames,
  preserveOrder = false,
  showProjects = true,
  value,
  setInputNode,
  onSelect
}: {
  /** `project` shows at the end of its row. */
  worktrees: (Worktree & { project?: string })[]
  sharedNames: ReadonlySet<string>
  /** Keep the caller’s order when filtering instead of ranking by match score. */
  preserveOrder?: boolean
  showProjects?: boolean
  /** Absent when picking runs an action rather than setting a field. */
  value?: string
  setInputNode?: (node: HTMLInputElement | null) => void
  onSelect: (workspaceId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const menu = value === undefined ? 'menu' : undefined
  const [inputFocused, setInputFocused] = React.useState(false)
  const listRef = React.useRef<HTMLDivElement | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const optionIdPrefix = `${React.useId()}option`
  const [query, setQuery] = React.useState('')
  const [highlightedId, setHighlightedId] = React.useState<string | null>(null)

  const filtered = React.useMemo(() => {
    const matches = filterWorkspaceComboboxOptions(worktrees, query, sharedNames)
    if (!preserveOrder || matches === worktrees) {
      return matches
    }
    const matching = new Set(matches.map(({ id }) => id))
    return worktrees.filter(({ id }) => matching.has(id))
  }, [worktrees, query, sharedNames, preserveOrder])
  const itemIds = React.useMemo(() => filtered.map((worktree) => worktree.id), [filtered])
  const indexById = React.useMemo(() => new Map(itemIds.map((id, index) => [id, index])), [itemIds])
  // A highlight that left the results falls back to the first match, as cmdk does.
  const activeId =
    highlightedId !== null && indexById.has(highlightedId) ? highlightedId : (itemIds[0] ?? null)
  const activeIndex = activeId === null ? -1 : (indexById.get(activeId) ?? -1)

  const { virtualItems, totalSize, scrollToIndex, scrollToOffset } = useWindowedCommandVirtualizer({
    itemKeys: itemIds,
    scrollElement: () => listRef.current,
    estimateSize: () => (menu ? MENU_OPTION_HEIGHT : WORKSPACE_OPTION_HEIGHT),
    activeIndex,
    overscan: WORKSPACE_OPTION_OVERSCAN,
    initialRect: { width: 0, height: WORKSPACE_LIST_MAX_HEIGHT }
  })

  const setInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node
      setInputNode?.(node)
    },
    [setInputNode]
  )
  useCommandInputActiveDescendant(
    inputRef,
    activeIndex >= 0 ? `${optionIdPrefix}-${activeIndex}` : null
  )

  const handleQueryChange = (nextQuery: string): void => {
    setQuery(nextQuery)
    setHighlightedId(null)
    scrollToOffset(0)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    const navigation = getWindowedCommandNavigation(event, itemIds, activeId)
    if (navigation) {
      event.preventDefault()
      if (navigation.targetId !== null) {
        setHighlightedId(navigation.targetId)
        scrollToIndex(indexById.get(navigation.targetId) ?? 0, { align: 'auto' })
      }
      return
    }
    if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event) && activeId !== null) {
      event.preventDefault()
      onSelect(activeId)
    }
  }

  return (
    <Command shouldFilter={false} surface={menu}>
      <CommandInput
        ref={setInputRef}
        {...(menu && {
          variant: menu,
          wrapperClassName: 'relative h-7 shrink-0 border-0 px-0',
          iconClassName:
            'pointer-events-none absolute left-2.5 block size-3.5 stroke-[1.5] text-muted-foreground opacity-100',
          className: 'h-full pl-8 pr-2.5',
          onFocus: () => setInputFocused(true),
          onBlur: () => setInputFocused(false)
        })}
        value={query}
        onValueChange={handleQueryChange}
        onKeyDown={handleKeyDown}
        placeholder={t(
          'auto.components.automations.WorkspaceCombobox.8e9c8cc6b5',
          'Search workspaces...'
        )}
      />
      <CommandList ref={listRef} className="max-h-72">
        {filtered.length === 0 ? (
          <div
            className={cn(
              'text-center text-muted-foreground',
              menu ? 'py-2 text-[13px]' : 'py-6 text-sm'
            )}
          >
            {t('auto.components.automations.WorkspaceCombobox.ee5b280eba', 'No workspaces found.')}
          </div>
        ) : (
          <div className="relative w-full" style={{ height: totalSize }}>
            {virtualItems.map((virtualRow) => {
              const worktree = filtered[virtualRow.index]
              if (!worktree) {
                return null
              }
              return (
                <CommandOption
                  key={worktree.id}
                  value={worktree.id}
                  density={menu}
                  selection={menu}
                  title={menu ? `${worktree.displayName} · ${worktree.path}` : undefined}
                  id={`${optionIdPrefix}-${virtualRow.index}`}
                  aria-posinset={virtualRow.index + 1}
                  aria-setsize={filtered.length}
                  selected={worktree.id === activeId && (!menu || inputFocused)}
                  onHighlight={() => {
                    if (menu && !inputFocused) {
                      inputRef.current?.focus({ preventScroll: true })
                    }
                    setHighlightedId(worktree.id)
                  }}
                  onSelect={() => onSelect(worktree.id)}
                  className="absolute left-0 top-0 w-full"
                  style={{
                    height: virtualRow.size,
                    transform: `translateY(${virtualRow.start}px)`
                  }}
                >
                  {!menu ? (
                    <Check
                      className={cn('size-4', value === worktree.id ? 'opacity-100' : 'opacity-0')}
                    />
                  ) : (
                    <Folder className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                  )}
                  <span className="truncate">
                    <WorkspaceName worktree={worktree} sharedNames={sharedNames} />
                  </span>
                  {showProjects && worktree.project ? (
                    <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 text-xs text-muted-foreground">
                      {worktree.project}
                    </span>
                  ) : null}
                </CommandOption>
              )
            })}
          </div>
        )}
      </CommandList>
    </Command>
  )
}

export function WorkspaceCombobox({
  worktrees,
  value,
  invalid,
  triggerClassName,
  disabled,
  onValueChange
}: {
  worktrees: Worktree[]
  value: string
  invalid?: boolean
  triggerClassName?: string
  disabled?: boolean
  onValueChange: (workspaceId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const field = useFieldError(
    Boolean(invalid) &&
      t(
        'auto.components.automations.AutomationsPage.32534e7c9c',
        'Choose an available workspace before saving.'
      )
  )
  const selectWorkspaceLabel = t(
    'auto.components.automations.WorkspaceCombobox.66a0cd9628',
    'Select workspace'
  )
  const [open, setOpen] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const focusFrameRef = React.useRef<number | null>(null)
  const sharedNames = React.useMemo(() => sharedWorkspaceNames(worktrees), [worktrees])
  const selected = worktrees.find((worktree) => worktree.id === value) ?? null

  const cancelFocusFrame = React.useCallback((): void => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  const setInputNode = React.useCallback(
    (node: HTMLInputElement | null): void => {
      if (node === null) {
        cancelFocusFrame()
      }
      inputRef.current = node
    },
    [cancelFocusFrame]
  )

  const focusSearchInput = React.useCallback(() => {
    cancelFocusFrame()
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [cancelFocusFrame])

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (!nextOpen) {
        cancelFocusFrame()
      }
    },
    [cancelFocusFrame]
  )

  const handleSelect = React.useCallback(
    (workspaceId: string) => {
      onValueChange(workspaceId)
      setOpen(false)
    },
    [onValueChange]
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          {...field.props}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={selectWorkspaceLabel}
          disabled={disabled}
          className={cn('h-9 w-full justify-between', triggerClassName)}
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected ? (
              <WorkspaceName worktree={selected} sharedNames={sharedNames} />
            ) : (
              selectWorkspaceLabel
            )}
          </span>
          <ChevronsUpDown className="size-4 opacity-50" />
        </Button>
      </PopoverTrigger>
      {field.hint}
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[18rem] p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusSearchInput()
        }}
      >
        <WorkspaceComboboxList
          worktrees={worktrees}
          sharedNames={sharedNames}
          value={value}
          setInputNode={setInputNode}
          onSelect={handleSelect}
        />
      </PopoverContent>
    </Popover>
  )
}
