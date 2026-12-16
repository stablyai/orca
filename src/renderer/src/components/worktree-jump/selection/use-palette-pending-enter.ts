import { useCallback, useLayoutEffect, useRef } from 'react'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { isPaletteNavigationKey } from './use-palette-keyboard-selection-reveal'

type PendingEnter = { openInComposer: boolean } | 'dropped-navigation' | null

export function usePalettePendingEnter({
  visible,
  query,
  deferredQuery,
  scope,
  filterSelection,
  includesSettings,
  waitingForSettings,
  settingsStatus,
  resultsReady,
  selectionMovedByUserRef,
  selectedItemId,
  commandSelectedItemId,
  listRef,
  taskItems,
  handleSelectTask
}: WorktreeJumpPaletteController) {
  const pending = useRef<PendingEnter>(null)
  const cancel = useCallback(() => {
    pending.current = null
  }, [])

  useLayoutEffect(() => cancel, [cancel, visible, query, scope, filterSelection])
  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    // React can batch close + reopen into a single visible commit.
    const unsubscribe = subscribeAppStoreKeys(['activeModal', 'modalData'], cancel)
    window.addEventListener('blur', cancel)
    return () => {
      unsubscribe()
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, visible])

  useLayoutEffect(() => {
    if (includesSettings && settingsStatus === 'failed') {
      cancel()
      return
    }
    const intent = pending.current
    if (
      !intent ||
      intent === 'dropped-navigation' ||
      !resultsReady ||
      waitingForSettings ||
      query !== deferredQuery
    ) {
      return
    }
    // Let cmdk commit the ranked default before activating it.
    queueMicrotask(() => {
      if (pending.current !== intent) {
        return
      }
      cancel()
      const row = listRef.current?.querySelector<HTMLElement>(
        '[cmdk-item][aria-selected="true"]:not([aria-disabled="true"])'
      )
      if (!row || row.dataset.value === CREATE_WORKTREE_ITEM_ID) {
        return
      }
      const task = intent.openInComposer && taskItems.find((item) => item.id === row.dataset.value)
      if (task) {
        handleSelectTask(task.result, true)
      } else {
        row.click()
      }
    })
  }, [
    cancel,
    deferredQuery,
    handleSelectTask,
    includesSettings,
    listRef,
    query,
    resultsReady,
    settingsStatus,
    taskItems,
    waitingForSettings
  ])

  return {
    cancel,
    onKeyDown: (event: React.KeyboardEvent, skeleton: boolean, openInComposer: boolean) => {
      if (isPaletteNavigationKey(event) || event.key === 'PageUp' || event.key === 'PageDown') {
        pending.current = skeleton ? 'dropped-navigation' : null
        if (skeleton) {
          event.stopPropagation()
        }
        return
      }
      if (event.key !== 'Enter' || event.defaultPrevented) {
        return
      }
      const explicitSelection =
        resultsReady && selectionMovedByUserRef.current && selectedItemId === commandSelectedItemId
      if (!waitingForSettings || explicitSelection) {
        cancel()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (pending.current !== 'dropped-navigation') {
        pending.current = { openInComposer }
      }
    }
  }
}
