import { useCallback, useLayoutEffect, useRef } from 'react'
import { isCmdJPaletteQueryTooLarge } from '@/components/cmd-j/palette-results'
import { getBrowserWorkspaceActionAvailability } from '@/components/cmd-j/quick-action-context'
import {
  isHostClassificationPending,
  useListedDomainParserReady
} from '@/components/tab-bar/create-entry/tab-create-entry-url-classification'
import {
  consumeCmdJRowIndex,
  pendingCmdJRowIndex,
  subscribeCmdJRowIndexJump
} from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import { getPaletteEnterAction } from './palette-enter-action'
import { isPaletteNavigationKey } from './use-palette-keyboard-selection-reveal'

type PendingEnter = { openInComposer: boolean; itemId: string | null } | null

export function usePalettePendingEnter({
  visible,
  openSession,
  query,
  deferredQuery,
  paletteSearchQuery,
  buildQuickActionContext,
  scope,
  filterSelection,
  includesSettings,
  waitingForSettings,
  settingsUnavailable,
  tabsReady,
  resultsReady,
  explicitSelectionRef,
  selectedItemId,
  missingExplicitItemId,
  commandSelectedItemId,
  listRef,
  taskItems,
  handleSelectTask
}: WorktreeJumpPaletteController) {
  const parserStatus = useListedDomainParserReady()
  const waitingForHost =
    scope === 'all' &&
    query === deferredQuery &&
    (parserStatus === 'idle' || parserStatus === 'loading') &&
    !isCmdJPaletteQueryTooLarge(paletteSearchQuery) &&
    isHostClassificationPending(paletteSearchQuery, { requireListedDomain: true }) &&
    getBrowserWorkspaceActionAvailability(buildQuickActionContext()).available
  const waitingForDefault = waitingForSettings || waitingForHost || !tabsReady
  const rankingReady = resultsReady && !waitingForDefault && query === deferredQuery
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
    const unsubscribeJump = subscribeCmdJRowIndexJump(() => {
      if (pendingCmdJRowIndex(openSession) !== undefined) {
        pending.current = null
      }
    })
    window.addEventListener('blur', cancel)
    return () => {
      unsubscribe()
      unsubscribeJump()
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, openSession, visible])

  // Explicit tab choices survive a failed Settings retry.
  useLayoutEffect(() => {
    if (includesSettings && settingsUnavailable && !pending.current?.itemId) {
      cancel()
    }
  }, [cancel, includesSettings, settingsUnavailable])

  useLayoutEffect(() => {
    if (rankingReady) {
      droppedNavigation.current = false
    }
    const intent = pending.current
    if (!intent || (intent.itemId ? !tabsReady : !rankingReady)) {
      return
    }
    // Let cmdk commit the ranked default before activating it.
    queueMicrotask(() => {
      if (pending.current !== intent) {
        return
      }
      cancel()
      const target = intent.itemId
        ? `[data-value="${CSS.escape(intent.itemId)}"]`
        : '[aria-selected="true"]'
      const row = listRef.current?.querySelector<HTMLElement>(
        `[cmdk-item]${target}:not([aria-disabled="true"])`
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
  }, [cancel, handleSelectTask, listRef, rankingReady, tabsReady, taskItems])

  const selectedTask = resultsReady && taskItems.find((item) => item.id === commandSelectedItemId)
  return {
    cancel,
    selectedTask,
    onKeyDown: (event: React.KeyboardEvent, skeleton: boolean) => {
      if (isPaletteNavigationKey(event) || event.key === 'PageUp' || event.key === 'PageDown') {
        cancel()
        if (skeleton || query !== deferredQuery) {
          droppedNavigation.current = true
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
      const taskToCompose = openInComposer && selectedTask
      const action = getPaletteEnterAction({
        query,
        deferredQuery,
        openInComposer,
        // The composer shortcut targets the highlighted task even during a retry.
        waitingForSettings: waitingForDefault && !taskToCompose,
        selectedItemId:
          resultsReady && selectedItemId === commandSelectedItemId ? selectedItemId : null,
        explicitSelection: explicitSelectionRef.current,
        droppedNavigation: droppedNavigation.current && !rankingReady
      })
      if (action === 'activate' && !taskToCompose && !missingExplicitItemId) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (action === 'discard') {
        return
      }
      if (action === 'defer' || missingExplicitItemId) {
        pending.current = { openInComposer, itemId: missingExplicitItemId }
      } else if (taskToCompose) {
        handleSelectTask(taskToCompose.result, true)
      }
    }
  }
}
