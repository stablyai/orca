import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { subscribeCmdJRowIndexJump } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import type { WorktreeJumpPaletteFilter } from '../results/use-worktree-jump-palette-filter'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteQuickActions } from './use-worktree-jump-palette-quick-actions'
import type { WorktreeJumpPaletteSections } from '../results/use-worktree-jump-palette-sections'
import type { useWorktreeJumpPaletteSelectionActions } from '../selection/use-worktree-jump-palette-selection-actions'
import type { WorktreeJumpPaletteSelectionLifecycle } from '../selection/use-worktree-jump-palette-selection-lifecycle'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from './use-worktree-jump-palette-worktrees'
import type { WorktreeJumpPaletteTaskUrl } from '../tasks/use-worktree-jump-palette-task-url'
import { createWorktreeJumpPaletteWorktreeHandler } from './worktree-jump-palette-create-worktree'

type WorktreeJumpPaletteCreateActionInput = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteLocalState &
  WorktreeJumpPaletteFilter &
  WorktreeJumpPaletteQuickActions &
  WorktreeJumpPaletteSections &
  ReturnType<typeof useWorktreeJumpPaletteSelectionActions> &
  WorktreeJumpPaletteSelectionLifecycle &
  WorktreeJumpPaletteTaskUrl &
  Pick<WorktreeJumpPaletteWorktrees, 'hasQuery'> & {
    recentTabsReady: boolean
    revealResultsNow: () => void
  }

export function useWorktreeJumpPaletteCreateAction({
  digitShortcutItemsRef,
  paletteSections,
  visible,
  hasQuery,
  query,
  scope,
  handleSelectItem,
  inputRef,
  setDialogElement,
  recentTabsReady,
  revealResultsNow,
  ...createWorktreeInput
}: WorktreeJumpPaletteCreateActionInput) {
  // A digit shortcut that lands before the rows exist waits for them instead of being dropped.
  const pendingRowJumpRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    digitShortcutItemsRef.current = paletteSections.visibleOpenTabItems
  }, [digitShortcutItemsRef, paletteSections])
  useEffect(() => {
    if (!visible || hasQuery || query.length > 0 || scope === 'bots') {
      pendingRowJumpRef.current = null
      return
    }
    return subscribeCmdJRowIndexJump((index) => {
      if (!recentTabsReady) {
        pendingRowJumpRef.current = index
        revealResultsNow()
        return
      }
      const item = digitShortcutItemsRef.current[index]
      if (item) {
        handleSelectItem(item)
      }
    })
  }, [
    digitShortcutItemsRef,
    handleSelectItem,
    hasQuery,
    query.length,
    recentTabsReady,
    revealResultsNow,
    scope,
    visible
  ])
  useEffect(() => {
    if (!visible || hasQuery || query.length > 0 || scope === 'bots') {
      pendingRowJumpRef.current = null
      return
    }
    const index = pendingRowJumpRef.current
    if (!recentTabsReady || index === null) {
      return
    }
    pendingRowJumpRef.current = null
    const item = digitShortcutItemsRef.current[index]
    if (item) {
      handleSelectItem(item)
    }
  }, [
    digitShortcutItemsRef,
    handleSelectItem,
    hasQuery,
    query.length,
    recentTabsReady,
    scope,
    visible
  ])

  const handleCreateWorktree = createWorktreeJumpPaletteWorktreeHandler(createWorktreeInput)

  const handleCloseAutoFocus = useCallback((event: Event) => event.preventDefault(), [])
  const focusPaletteInput = useCallback(() => inputRef.current?.focus(), [inputRef])
  const setDialogElementFromNode = useCallback(
    (node: HTMLDivElement | null) =>
      setDialogElement(node?.closest<HTMLElement>('[role="dialog"]') ?? null),
    [setDialogElement]
  )
  const handleOpenAutoFocus = useCallback((_event: Event) => {}, [])
  return {
    handleCreateWorktree,
    handleCloseAutoFocus,
    focusPaletteInput,
    setDialogElementFromNode,
    handleOpenAutoFocus
  }
}

export type WorktreeJumpPaletteCreateAction = ReturnType<typeof useWorktreeJumpPaletteCreateAction>
