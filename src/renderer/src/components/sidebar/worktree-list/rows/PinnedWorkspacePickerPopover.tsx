import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Pin } from 'lucide-react'
import { Command, CommandInput, CommandList } from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { useWindowedCommandVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import type { WorktreeOccurrencePlan } from '../../../../../../shared/sidebar-list/lineage/worktree-occurrence-plan'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  clampWorktreeParentPickerIndex,
  filterWorktreeParentCandidates
} from '../../workspace-actions/parenting/worktree-parent-picker-filtering'
import {
  PICKER_LIST_MAX_HEIGHT,
  PICKER_ROW_HEIGHT,
  PICKER_ROW_OVERSCAN,
  PICKER_VIEWPORT_PADDING
} from '../../workspace-actions/parenting/worktree-parent-picker-placement'
import {
  getWorktreeParentPickerFocusRestoreTarget,
  handleWorktreeParentPickerKeyDown
} from '../../workspace-actions/parenting/WorktreeParentPickerPopover'
import { PinnedWorkspacePickerList } from './PinnedWorkspacePickerList'
import {
  getPinnedWorkspaceCandidates,
  type PinnedWorkspaceCandidate
} from './pinned-workspace-picker-model'
import { usePinnedWorkspacePickerAnchor } from './use-pinned-workspace-picker-anchor'

export function PinnedWorkspacePickerPopover({
  open,
  anchorElement,
  onOpenChange,
  occurrencePlan,
  repoMap,
  defaultHostId
}: {
  open: boolean
  anchorElement: HTMLElement | null
  onOpenChange: (open: boolean) => void
  occurrencePlan: WorktreeOccurrencePlan<Worktree>
  repoMap: ReadonlyMap<string, Repo>
  defaultHostId: ExecutionHostId
}): React.JSX.Element | null {
  const t = useTranslate()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const repos = useAppStoreKey('repos')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const optionIdPrefix = `${useId()}option`
  const [search, setSearch] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const candidates = useMemo(
    () => getPinnedWorkspaceCandidates({ occurrencePlan, repoMap, repos, defaultHostId }),
    [defaultHostId, occurrencePlan, repoMap, repos]
  )
  const candidateByWorktree = useMemo(
    () => new Map(candidates.map((candidate) => [candidate.worktree, candidate])),
    [candidates]
  )
  const { anchorRect, virtualAnchorRef, suppressInitialOutsideCloseRef } =
    usePinnedWorkspacePickerAnchor({
      open,
      anchorElement,
      candidateCount: candidates.length,
      onOpenChange
    })

  const handleSelect = useCallback(
    (candidate: PinnedWorkspaceCandidate) => {
      onOpenChange(false)
      void activateWorktreeFromSidebar(candidate.worktree.id, candidate.executionHostId)
    },
    [onOpenChange]
  )

  const filtered = useMemo(
    () =>
      filterWorktreeParentCandidates(
        candidates.map((candidate) => candidate.worktree),
        search,
        repoMap,
        (worktree) => candidateByWorktree.get(worktree)?.repo?.displayName
      ).flatMap((worktree) => {
        const candidate = candidateByWorktree.get(worktree)
        return candidate ? [candidate] : []
      }),
    [candidateByWorktree, candidates, repoMap, search]
  )
  const activeIndex = clampWorktreeParentPickerIndex(highlightedIndex, filtered.length)
  const itemKeys = useMemo(() => filtered.map((candidate) => candidate.key), [filtered])

  const { virtualItems, totalSize, scrollToIndex, scrollToOffset } = useWindowedCommandVirtualizer({
    itemKeys,
    scrollElement: () => listRef.current,
    estimateSize: () => PICKER_ROW_HEIGHT,
    activeIndex,
    overscan: PICKER_ROW_OVERSCAN,
    initialRect: { width: 0, height: PICKER_LIST_MAX_HEIGHT }
  })
  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setSearch(nextSearch)
      setHighlightedIndex(0)
      scrollToOffset(0)
    },
    [scrollToOffset]
  )

  const moveHighlight = useCallback(
    (nextIndex: number) => {
      setHighlightedIndex(nextIndex)
      scrollToIndex(nextIndex, { align: 'auto' })
    },
    [scrollToIndex]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      handleWorktreeParentPickerKeyDown({
        event,
        candidates: filtered,
        activeIndex,
        moveHighlight,
        selectParent: handleSelect
      })
    },
    [activeIndex, filtered, handleSelect, moveHighlight]
  )

  useEffect(() => {
    const input = inputRef.current
    if (!input) {
      return
    }
    const activeOptionId = filtered.length > 0 ? `${optionIdPrefix}-${activeIndex}` : null
    if (activeOptionId) {
      input.setAttribute('aria-activedescendant', activeOptionId)
    } else {
      input.removeAttribute('aria-activedescendant')
    }
  })

  if (!anchorRect) {
    return null
  }

  return (
    <Popover modal open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={virtualAnchorRef} />
      <PopoverContent
        align="start"
        side="right"
        sideOffset={8}
        collisionPadding={PICKER_VIEWPORT_PADDING}
        aria-label={t('sidebar.pinnedPicker.title', 'Pinned workspaces')}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          getWorktreeParentPickerFocusRestoreTarget(anchorElement)?.focus()
        }}
        onInteractOutside={(event) => {
          if (suppressInitialOutsideCloseRef.current) {
            event.preventDefault()
          }
        }}
      >
        <div className="flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border bg-muted/30 px-3 py-2 text-[11px] font-medium leading-none text-muted-foreground">
          <Pin aria-hidden="true" className="size-3 shrink-0" />
          <span className="min-w-0 truncate">
            {t('sidebar.pinnedPicker.title', 'Pinned workspaces')}
          </span>
        </div>
        <Command shouldFilter={false} className="min-h-0">
          <CommandInput
            ref={inputRef}
            value={search}
            onValueChange={handleSearchChange}
            onKeyDown={handleKeyDown}
            wrapperClassName="shrink-0"
            placeholder={t('sidebar.pinnedPicker.searchPlaceholder', 'Search pinned workspaces...')}
          />
          <CommandList ref={listRef} className="max-h-72 min-h-0 flex-1">
            {filtered.length === 0 ? (
              <div className="py-6 text-center text-sm text-muted-foreground">
                {t('sidebar.pinnedPicker.empty', 'No pinned workspaces.')}
              </div>
            ) : (
              <PinnedWorkspacePickerList
                filtered={filtered}
                virtualItems={virtualItems}
                totalSize={totalSize}
                activeIndex={activeIndex}
                optionIdPrefix={optionIdPrefix}
                activeWorktreeId={activeWorktreeId}
                activeWorkspaceExecutionHostId={activeWorkspaceExecutionHostId}
                onHighlight={setHighlightedIndex}
                onSelect={handleSelect}
              />
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
