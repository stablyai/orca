import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { findWorktreeById, findUniqueWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { compareWorktreeDisplayName } from '../../../../../shared/worktree/display-name-order'
import '@/components/sidebar/workspace-card/activity/worktree-card-empty-inputs'
import { branchDisplayName } from '@/components/sidebar/workspace-card/identity/worktree-branch-display'
import { getCyclicProjectedWorktreeLineageIds } from '../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import {
  clampWorktreeParentPickerIndex,
  filterWorktreeParentCandidates
} from '@/components/sidebar/workspace-actions/parenting/worktree-parent-picker-filtering'
import { PICKER_ROW_OVERSCAN } from '@/components/sidebar/workspace-actions/parenting/worktree-parent-picker-placement'
import {
  COMBOBOX_POPOVER_SURFACE,
  PICKER_ROW_TITLE_CLASS
} from '../type-ahead/type-ahead-combobox-styles'
import {
  sharesWorktreeLineageBoundary,
  type WorktreeLineageBoundary
} from '../../../../../shared/worktree/lineage/resolved-worktree-lineage'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isCrossStoreCreateParent } from '@/components/sidebar/workspace-actions/parenting/worktree-parent-candidates'
import { ParentMachineBadge } from '@/components/sidebar/workspace-actions/parenting/ParentMachineBadge'
import {
  getWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import type {
  ComposerParentWorktreePickerProps,
  ParentWorktreeCandidateListProps
} from './composer-parent-worktree-picker-props'
import { getFolderWorkspaceSubtreeIds } from './composer-parent-worktree-subtree'

// Own sizes, not the sidebar parent picker's: 40px title + subtitle rows, 28px None, 6 rows in view.
const CANDIDATE_ROW_HEIGHT = 40
const NO_PARENT_ROW_HEIGHT = 28
const LIST_PADDING = 4
const LIST_MAX_HEIGHT = 6 * CANDIDATE_ROW_HEIGHT + 2 * LIST_PADDING
const NO_PARENT_ROW_KEY = 'no-parent'

function ComposerParentWorktreePickerImpl({
  repoId,
  executionHostId,
  projectId,
  value,
  onChange,
  disabled = false,
  activeFolderWorkspaceId = null,
  compact = false,
  labelId: externalLabelId
}: ComposerParentWorktreePickerProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const baseId = useId()
  const labelId = externalLabelId ?? `${baseId}label`
  const valueId = `${baseId}value`

  // Archived parents cannot produce sidebar nesting, so do not promise it with a retained name.
  const parentName = useAppStore((s) => {
    if (!value) {
      return null
    }
    // A parent on another machine is picked by host identity; ids can repeat across stores.
    const parent = isWorktreeHostIdentity(value)
      ? getIndexedAllWorktrees(selectWorktreesByRepo(s)).find(
          (row) => getWorktreeHostIdentity(row) === value
        )
      : executionHostId
        ? findWorktreeById(s, value, executionHostId)
        : findUniqueWorktreeById(s, value)
    return parent && !parent.isArchived && !isWorktreeRetiredByRemoval(parent)
      ? parent.displayName
      : null
  })

  // Close during render when the drawer disables its trigger; portaled content would otherwise linger through a stale-open frame.
  if (open && disabled) {
    setOpen(false)
  }

  const handleSelect = useCallback(
    (nextId: string | null) => {
      onChange(nextId)
      setOpen(false)
    },
    [onChange]
  )

  const noneLabel = t('auto.components.ComposerParentWorktreePicker.none', 'None')
  const nestUnderLabel = t('auto.components.ComposerParentWorktreePicker.nestUnder', 'Nest under')

  const popover = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild aria-haspopup="listbox">
        {compact ? (
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-labelledby={`${labelId} ${valueId}`}
            disabled={disabled}
            className={cn(
              '-ml-2 flex h-7 w-[calc(100%+0.5rem)] min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-transparent bg-transparent px-2 text-left text-[12.5px] font-normal outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:opacity-50',
              parentName ? 'text-foreground' : 'text-muted-foreground'
            )}
          >
            <span id={valueId} className="truncate">
              {parentName ?? noneLabel}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
          </button>
        ) : (
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-labelledby={labelId}
            disabled={disabled}
            className="w-full justify-between"
          >
            <span className="truncate">{parentName ?? noneLabel}</span>
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        avoidCollisions
        collisionPadding={24}
        wheelScroll
        className={cn(
          'flex max-h-[min(var(--radix-popover-content-available-height),22rem)] w-[min(17rem,calc(100vw-3rem))] max-w-[calc(100vw-3rem)] flex-col overflow-hidden',
          COMBOBOX_POPOVER_SURFACE
        )}
        // Focus search instead of Radix’s content wrapper.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const content = event.currentTarget
          if (content instanceof HTMLElement) {
            content.querySelector<HTMLInputElement>('[data-slot="command-input"]')?.focus()
          }
        }}
      >
        <ParentWorktreeCandidateList
          repoId={repoId}
          executionHostId={executionHostId}
          projectId={projectId}
          value={value}
          activeFolderWorkspaceId={activeFolderWorkspaceId}
          onSelect={handleSelect}
        />
      </PopoverContent>
    </Popover>
  )

  if (compact) {
    return popover
  }

  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium text-muted-foreground">
        {nestUnderLabel}
      </span>
      {popover}
    </div>
  )
}

function ParentWorktreeCandidateList({
  repoId,
  executionHostId,
  value,
  activeFolderWorkspaceId,
  onSelect
}: ParentWorktreeCandidateListProps): React.JSX.Element {
  const t = useTranslate()
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const repoMap = useRepoMap()
  const worktreeLineageById = useAppStoreKey('worktreeLineageById')
  const workspaceLineageByChildKey = useAppStoreKey('workspaceLineageByChildKey')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const optionIdPrefix = `${useId()}option`
  const [search, setSearch] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)

  const { candidates, valueOf, isCrossStoreCandidate } = useMemo(() => {
    // Legacy rows inherit their real repo host, including candidates from another project.
    const childRepo = repoMap.get(repoId)
    const childBoundary: WorktreeLineageBoundary = {
      hostId: executionHostId ?? (childRepo ? getRepoExecutionHostId(childRepo) : undefined)
    }
    const isCrossStoreCandidate = (candidate: Worktree): boolean =>
      isCrossStoreCreateParent(childBoundary.hostId, candidate)
    const worktreeMap = getIndexedWorktreeMap(worktreesByRepo)
    const cyclicLineageIds = getCyclicProjectedWorktreeLineageIds(worktreeLineageById, worktreeMap)
    const folderSubtreeIds = activeFolderWorkspaceId
      ? getFolderWorkspaceSubtreeIds(
          activeFolderWorkspaceId,
          workspaceLineageByChildKey,
          worktreeLineageById,
          worktreeMap
        )
      : null
    const listed = getIndexedAllWorktrees(worktreesByRepo)
      .filter(
        (candidate) =>
          !candidate.isArchived &&
          !isWorktreeRetiredByRemoval(candidate) &&
          ((folderSubtreeIds === null && isCrossStoreCandidate(candidate)) ||
            (sharesWorktreeLineageBoundary(childBoundary, {
              ...candidate,
              hostId: getWorktreeExecutionHostId(candidate, repoMap.get(candidate.repoId))
            }) &&
              !cyclicLineageIds.has(candidate.id) &&
              (folderSubtreeIds === null || folderSubtreeIds.has(candidate.id))))
      )
      .sort(compareWorktreeDisplayName)
    return {
      candidates: listed,
      valueOf: (candidate: Worktree): string =>
        isCrossStoreCandidate(candidate) ? getWorktreeHostIdentity(candidate) : candidate.id,
      isCrossStoreCandidate
    }
  }, [
    activeFolderWorkspaceId,
    executionHostId,
    repoId,
    repoMap,
    workspaceLineageByChildKey,
    worktreeLineageById,
    worktreesByRepo
  ])

  const filtered = useMemo(
    () => filterWorktreeParentCandidates(candidates, search, repoMap),
    [candidates, search, repoMap]
  )
  const activeIndex = clampWorktreeParentPickerIndex(highlightedIndex, filtered.length + 1)

  const getItemKey = useCallback(
    (index: number) =>
      index === 0
        ? NO_PARENT_ROW_KEY
        : filtered[index - 1]
          ? getWorktreeHostIdentity(filtered[index - 1])
          : index,
    [filtered]
  )

  // Virtualize None at index 0; external rows would shift geometry and make scrollToIndex land short.
  const virtualizer = useVirtualizer({
    count: filtered.length + 1,
    getScrollElement: () => listRef.current,
    estimateSize: (index) => (index === 0 ? NO_PARENT_ROW_HEIGHT : CANDIDATE_ROW_HEIGHT),
    overscan: PICKER_ROW_OVERSCAN,
    paddingStart: LIST_PADDING,
    paddingEnd: LIST_PADDING,
    scrollPaddingStart: LIST_PADDING,
    scrollPaddingEnd: LIST_PADDING,
    getItemKey,
    // Seed the viewport until the popover measures next frame to avoid blank first paint.
    initialRect: { width: 0, height: LIST_MAX_HEIGHT }
  })

  const moveHighlight = useCallback(
    (nextIndex: number) => {
      setHighlightedIndex(nextIndex)
      virtualizer.scrollToIndex(nextIndex, { align: 'auto' })
    },
    [virtualizer]
  )

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      // Re-ranking invalidates the highlight; typing arms the top match, while no matches clamp to None.
      setSearch(nextSearch)
      setHighlightedIndex(nextSearch.trim().length > 0 ? 1 : 0)
      virtualizer.scrollToOffset(0)
    },
    [virtualizer]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (isCommandInputCaretKey(event)) {
        return
      }
      // Why: cmdk's root handler only knows the mounted virtual window, so own navigation here.
      const navigate = (nextIndex: number): void => {
        event.preventDefault()
        event.stopPropagation()
        moveHighlight(clampWorktreeParentPickerIndex(nextIndex, filtered.length + 1))
      }
      if (event.key === 'ArrowDown') {
        navigate(activeIndex + 1)
      } else if (event.key === 'ArrowUp') {
        navigate(activeIndex - 1)
      } else if (event.key === 'Home') {
        navigate(0)
      } else if (event.key === 'End') {
        navigate(filtered.length)
      } else if (event.key === 'Enter') {
        const candidate = activeIndex === 0 ? null : filtered[activeIndex - 1]
        if (activeIndex === 0 || candidate) {
          event.preventDefault()
          event.stopPropagation()
          onSelect(candidate ? valueOf(candidate) : null)
        }
      }
    },
    [activeIndex, filtered, moveHighlight, onSelect, valueOf]
  )

  // cmdk points aria-activedescendant at its empty registry; restore our virtual selection after each commit.
  useEffect(() => {
    inputRef.current?.setAttribute('aria-activedescendant', `${optionIdPrefix}-${activeIndex}`)
  })

  const virtualRows = virtualizer.getVirtualItems()

  return (
    <Command
      shouldFilter={false}
      surface="inline"
      className="max-h-[min(var(--radix-popover-content-available-height),22rem)] min-h-0"
    >
      <CommandInput
        ref={inputRef}
        value={search}
        onValueChange={handleSearchChange}
        onKeyDown={handleKeyDown}
        variant="picker"
        wrapperClassName="shrink-0"
        placeholder={t(
          'auto.components.ComposerParentWorktreePicker.searchPlaceholder',
          'Search workspaces...'
        )}
      />
      <CommandList ref={listRef} className="max-h-[248px] min-h-0 flex-1">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualRows.map((virtualRow) => {
            const rowIndex = virtualRow.index
            const candidate = rowIndex === 0 ? null : filtered[rowIndex - 1]
            if (rowIndex !== 0 && !candidate) {
              return null
            }
            const isHighlighted = rowIndex === activeIndex
            return (
              <div
                key={virtualRow.key}
                id={`${optionIdPrefix}-${rowIndex}`}
                role="option"
                aria-selected={(candidate ? valueOf(candidate) : null) === value}
                data-selected={isHighlighted || undefined}
                // Why `jump-palette-item`: selection chrome lives in main.css — flat accent is invisible on light popovers.
                className="jump-palette-item absolute top-0 right-1 left-1 flex cursor-default select-none items-center gap-2 overflow-hidden rounded-md py-1 pr-1 pl-1.5 outline-none"
                style={{
                  height: virtualRow.size,
                  transform: `translateY(${virtualRow.start}px)`
                }}
                onPointerMove={() => setHighlightedIndex(rowIndex)}
                onClick={() => onSelect(candidate ? valueOf(candidate) : null)}
              >
                <Check
                  className={cn(
                    'size-3.5 shrink-0',
                    (candidate ? valueOf(candidate) : null) !== value && 'opacity-0'
                  )}
                />
                {candidate ? (
                  <div className="min-w-0 flex-1">
                    <div className={PICKER_ROW_TITLE_CLASS}>{candidate.displayName}</div>
                    {/* Why h-3.5 without clipping: the 16px machine badge centers over the 14px line instead of growing the 40px row. */}
                    <div className="mt-0.5 flex h-3.5 min-w-0 items-center gap-1.5 text-[11px] leading-[14px] text-muted-foreground">
                      {candidate.hostId && isCrossStoreCandidate(candidate) ? (
                        <ParentMachineBadge hostId={candidate.hostId} />
                      ) : null}
                      <span className="truncate">
                        {[
                          repoMap.get(candidate.repoId)?.displayName,
                          branchDisplayName(candidate.branch)
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <span className={PICKER_ROW_TITLE_CLASS}>
                    {t('auto.components.ComposerParentWorktreePicker.none', 'None')}
                  </span>
                )}
              </div>
            )
          })}
        </div>
        {filtered.length === 0 && search.trim().length > 0 ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            {t('auto.components.ComposerParentWorktreePicker.noMatches', 'No matches.')}
          </div>
        ) : null}
      </CommandList>
    </Command>
  )
}

export const ComposerParentWorktreePicker = React.memo(ComposerParentWorktreePickerImpl)

export default ComposerParentWorktreePicker
