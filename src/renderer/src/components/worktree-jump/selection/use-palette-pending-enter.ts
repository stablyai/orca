import { useCallback, useLayoutEffect, useRef } from 'react'
import { consumeCmdJRowIndex } from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { getPaletteEnterAction } from './palette-enter-action'
import { isPaletteNavigationKey } from './use-palette-keyboard-selection-reveal'

type PendingEnter = { openInComposer: boolean } | null

export function usePalettePendingEnter({
  visible,
  openSession,
  query,
  deferredQuery,
  scope,
  filterSelection,
  includesSettings,
  waitingForSettings,
  settingsUnavailable,
  otherWindowOverview,
  resultsReady,
  explicitSelectionRef,
  selectedItemId,
  commandSelectedItemId,
  listRef,
  taskItems,
  handleSelectTask
}: WorktreeJumpPaletteController) {
  const rankingReady = resultsReady && !waitingForSettings && otherWindowOverview !== null
  const pending = useRef<PendingEnter>(null)
  const droppedNavigation = useRef(false)
  const cancel = useCallback(() => {
    pending.current = null
    if (openSession) {
      consumeCmdJRowIndex(openSession)
    }
  }, [openSession])

  useLayoutEffect(() => {
    droppedNavigation.current = false
    pending.current = null
  }, [openSession, query, scope, filterSelection])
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
    if (resultsReady) {
      droppedNavigation.current = false
    }
    if (includesSettings && settingsUnavailable) {
      cancel()
      return
    }
    const intent = pending.current
    if (!intent || !rankingReady || query !== deferredQuery) {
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
    rankingReady,
    resultsReady,
    settingsUnavailable,
    taskItems
  ])

  const selectedTask = resultsReady && taskItems.find((item) => item.id === commandSelectedItemId)
  return {
    cancel,
    selectedTask,
    onKeyDown: (event: React.KeyboardEvent, skeleton: boolean) => {
      if (isPaletteNavigationKey(event) || event.key === 'PageUp' || event.key === 'PageDown') {
        cancel()
        droppedNavigation.current = skeleton
        if (skeleton || query !== deferredQuery) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (event.key !== 'Enter') {
        return
      }
      const openInComposer = navigator.userAgent.includes('Mac') ? event.metaKey : event.ctrlKey
      cancel()
      if (openInComposer && selectedTask) {
        event.preventDefault()
        event.stopPropagation()
        if (query === deferredQuery) {
          handleSelectTask(selectedTask.result, true)
        }
        return
      }
      const action = getPaletteEnterAction({
        query,
        deferredQuery,
        waitingForSettings,
        selectedItemId:
          resultsReady && selectedItemId === commandSelectedItemId ? selectedItemId : null,
        explicitSelection: explicitSelectionRef.current,
        droppedNavigation: droppedNavigation.current
      })
      if (action === 'activate') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (action === 'defer') {
        pending.current = { openInComposer }
      }
    }
  }
}
