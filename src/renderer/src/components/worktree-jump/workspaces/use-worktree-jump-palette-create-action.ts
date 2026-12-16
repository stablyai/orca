import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  peekPendingCmdJLoadingInput,
  subscribeCmdJRowIndexJump,
  takePendingCmdJEarlyGestures,
  type ColdCmdJKeyGesture
} from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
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
  Pick<WorktreeJumpPaletteWorktrees, 'hasQuery'> & { revealResultsNow: () => void }

export function useWorktreeJumpPaletteCreateAction({
  digitShortcutItemsRef,
  paletteSections,
  visible,
  hasQuery,
  query,
  scope,
  deferredQuery,
  handleSelectItem,
  inputRef,
  coldCaretRef,
  liveScopeRef,
  setDialogElement,
  resultsReady,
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
      if (!resultsReady) {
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
    resultsReady,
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
    if (!resultsReady || index === null) {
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
    resultsReady,
    scope,
    visible
  ])

  const queuedEarlyGesturesRef = useRef<ColdCmdJKeyGesture[]>([])
  const replayingForKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!visible) {
      queuedEarlyGesturesRef.current = []
      replayingForKeyRef.current = null
      return
    }
    const replayKey = `${scope}\0${query}`
    if (replayingForKeyRef.current !== null && replayingForKeyRef.current !== replayKey) {
      queuedEarlyGesturesRef.current = []
      replayingForKeyRef.current = null
    }
    if (!resultsReady || deferredQuery !== query) {
      return
    }
    const newlyTaken = takePendingCmdJEarlyGestures()
    if (newlyTaken.length > 0) {
      queuedEarlyGesturesRef.current.push(...newlyTaken)
      replayingForKeyRef.current = replayKey
    }
    if (queuedEarlyGesturesRef.current.length === 0) {
      return
    }
    let frameId: number | null = null
    const replayNext = (): void => {
      frameId = null
      const input = inputRef.current
      const gesture = queuedEarlyGesturesRef.current.shift()
      if (!input || !gesture) {
        return
      }
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: gesture.key,
          code: gesture.code ?? '',
          ctrlKey: Boolean(gesture.ctrlKey),
          metaKey: Boolean(gesture.metaKey),
          shiftKey: Boolean(gesture.shiftKey),
          altKey: Boolean(gesture.altKey),
          bubbles: true,
          cancelable: true
        })
      )
      if (queuedEarlyGesturesRef.current.length > 0) {
        // Yield a frame between gestures so React commits selection updates (e.g. ArrowDown before Enter).
        frameId = window.requestAnimationFrame(replayNext)
      }
    }
    frameId = window.requestAnimationFrame(replayNext)
    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId)
      }
    }
  }, [deferredQuery, inputRef, query, resultsReady, scope, visible])

  const handleCreateWorktree = createWorktreeJumpPaletteWorktreeHandler(createWorktreeInput)

  const handleCloseAutoFocus = useCallback((event: Event) => event.preventDefault(), [])
  const focusPaletteInput = useCallback(() => inputRef.current?.focus(), [inputRef])
  const setDialogElementFromNode = useCallback(
    (node: HTMLDivElement | null) =>
      setDialogElement(node?.closest<HTMLElement>('[role="dialog"]') ?? null),
    [setDialogElement]
  )
  const handleOpenAutoFocus = useCallback(
    (event: Event) => {
      const latestSnapshot = peekPendingCmdJLoadingInput()
      const caret = latestSnapshot
        ? (() => {
            const offset =
              liveScopeRef.current === 'bots' &&
              latestSnapshot.enteredBotScope &&
              (latestSnapshot.query.startsWith('@') || latestSnapshot.query.startsWith('＠'))
                ? 1
                : 0
            return {
              start: Math.max(0, latestSnapshot.selectionStart - offset),
              end: Math.max(0, latestSnapshot.selectionEnd - offset)
            }
          })()
        : coldCaretRef.current
      if (!caret) {
        return
      }
      coldCaretRef.current = null
      const input = inputRef.current
      if (!input) {
        return
      }
      // Preserve the exact caret from the cold-load fallback so Radix autofocus does not select-all and overwrite typed text.
      event.preventDefault()
      input.focus({ preventScroll: true })
      const start = Math.min(caret.start, input.value.length)
      const end = Math.min(caret.end, input.value.length)
      input.setSelectionRange(start, end)
    },
    [coldCaretRef, inputRef, liveScopeRef]
  )
  return {
    handleCreateWorktree,
    handleCloseAutoFocus,
    focusPaletteInput,
    setDialogElementFromNode,
    handleOpenAutoFocus
  }
}

export type WorktreeJumpPaletteCreateAction = ReturnType<typeof useWorktreeJumpPaletteCreateAction>
