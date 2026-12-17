import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { areSelectionsEqual } from '@/lib/list-interaction/list-multi-selection'
import { useAppStore } from '@/store'
import { focusedTabSelectionKey } from '@/store/slices/tabs/focused-tab-selection-key'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
import { toastSidebarRowRevealMissing } from './sidebar-row-reveal-missing'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { getRenderRowSidebarKey, rowKeyMatchesRenderRow } from './render-row-lookup'
import {
  getPreferredMountedWorktreeOptionId,
  revealMountedSidebarRowElement,
  revealMountedWorktreeElement
} from './mounted-row-reveal'
import { unfoldProjectsSectionForReveal } from './reveal-ancestors'
import {
  expandGroupsForWorktreeReveal,
  isPendingBotsReveal,
  isPendingRevealOwnedOutsideProjects,
  MAX_REVEAL_RETRIES,
  preparePendingSidebarRowReveal,
  resolvePendingWorktreeRevealTarget as resolveWorktree,
  type PendingSidebarRevealArgs
} from './pending-reveal-inputs'
import { appStoreActions } from '@/store/actions'

// Only a rename can transfer focus when the lazy row eventually mounts.
export function watchPendingSidebarRename(root: () => Node | null, cancel: () => void): () => void {
  const menu = document.activeElement?.closest('[role="menu"]')
  const cancelOutside = ({ target, type }: Event): void => {
    if (
      target instanceof Node &&
      !menu?.contains(target) &&
      !(menu && type === 'focusin' && target === document.body) &&
      !root()?.contains(target)
    ) {
      cancel()
    }
  }
  const ui = ['activeView', 'activeModal', 'sidebarOpen', 'sidebarBody'] as const
  const ids = ['activeWorkspaceKey', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'] as const
  const unsubscribe = subscribeAppStoreKeys(
    [...ui, ...ids, 'activeTabId', 'activeTabType', 'activeFileId', 'activeBrowserTabId'],
    cancel
  )
  const readSelection = () => {
    const state = useAppStore.getState()
    const key = state.activeWorkspaceKey ?? state.activeWorktreeId
    return key && focusedTabSelectionKey(state, normalizeWorkspaceSessionKeyToWorkspaceId(key))
  }
  const selection = readSelection()
  const checkTabs = () => {
    if (readSelection() !== selection) {
      cancel()
    }
  }
  const stopTabs = subscribeAppStoreKeys(['groupsByWorktree', 'activeGroupIdByWorktree'], checkTabs)
  document.addEventListener('focusin', cancelOutside, true)
  document.addEventListener('pointerdown', cancelOutside, true)
  return () => {
    unsubscribe()
    stopTabs()
    document.removeEventListener('focusin', cancelOutside, true)
    document.removeEventListener('pointerdown', cancelOutside, true)
  }
}

type RevealRequest = NonNullable<
  PendingSidebarRevealArgs['pendingRevealWorktree' | 'pendingRevealSidebarRow']
>

export function usePendingSidebarReveal(
  args: PendingSidebarRevealArgs & { selectedWorktreeIds: ReadonlySet<string> }
): void {
  const [pendingRevealRetryTick, setPendingRevealRetryTick] = useState(0)
  const retryRef = useRef<{ request: RevealRequest; count: number } | null>(null)
  const argsRef = useRef(args)
  useLayoutEffect(() => {
    const previous = argsRef.current
    argsRef.current = args
    const request = args.pendingRevealWorktree
    if (
      request?.beginRename &&
      request === previous.pendingRevealWorktree &&
      args.selectedWorktreeIds !== previous.selectedWorktreeIds &&
      !areSelectionsEqual(args.selectedWorktreeIds, previous.selectedWorktreeIds)
    ) {
      args.clearPendingRevealWorktreeId(request)
    }
  })

  const {
    pendingRevealWorktree,
    pendingRevealSidebarRow,
    clearPendingRevealWorktreeId,
    clearPendingRevealSidebarRow,
    renderRows,
    virtualizer,
    schedulePendingRevealFrame,
    cancelPendingRevealFrames,
    flashRevealedRow,
    markRevealScroll,
    pinnedDisplayPolicy
  } = args

  useLayoutEffect(() => {
    if (!pendingRevealWorktree?.beginRename) {
      return
    }
    const cancel = () => clearPendingRevealWorktreeId(pendingRevealWorktree)
    const target = readSidebarRevealTarget()
    if (
      target.section !== 'projects' ||
      target.worktreeId !== pendingRevealWorktree.worktreeId ||
      target.executionHostId !== (pendingRevealWorktree.executionHostId ?? null)
    ) {
      return cancel()
    }
    return watchPendingSidebarRename(() => {
      const current = argsRef.current
      const list = current.scrollRef.current
      const { targetIndex } = resolveWorktree(current, pendingRevealWorktree)
      const row = current.renderRows[targetIndex]
      const id =
        list && row && getPreferredMountedWorktreeOptionId(list, row, pendingRevealWorktree)
      const option = id ? document.getElementById(id) : null
      return list?.contains(option) ? option : null
    }, cancel)
  }, [pendingRevealWorktree, clearPendingRevealWorktreeId])

  // The store replaces a row reveal with a workspace reveal and vice versa.
  useEffect(() => {
    const request = pendingRevealWorktree ?? pendingRevealSidebarRow
    if (!request) {
      return
    }
    const key = pendingRevealWorktree ? 'pendingRevealWorktree' : 'pendingRevealSidebarRow'
    let cancelled = false
    const isCurrent = () => !cancelled && useAppStore.getState()[key] === request
    if (!isCurrent()) {
      return
    }
    const current = argsRef.current
    if ('worktreeId' in request) {
      const { worktreeId, executionHostId } = request
      supersedeVirtualizedScrollAnchorRestore(current.scrollRef.current)
      if (
        !(request.rowKey || request.keepCollapsedGroups) &&
        current.agentSendTargetWorktreeId !== worktreeId &&
        !isPendingRevealOwnedOutsideProjects(request)
      ) {
        expandGroupsForWorktreeReveal(current, worktreeId, executionHostId)
      }
    } else if (!preparePendingSidebarRowReveal(current, request)) {
      return
    }

    const retry = (): boolean => {
      const previous = retryRef.current
      const count = previous?.request === request ? previous.count + 1 : 1
      if (count > MAX_REVEAL_RETRIES) {
        return false
      }
      retryRef.current = { request, count }
      schedulePendingRevealFrame(() => {
        if (isCurrent()) {
          setPendingRevealRetryTick((tick) => tick + 1)
        }
      })
      return true
    }
    const finish = (keepForBots = false): void => {
      retryRef.current = null
      requestVirtualizedScrollAnchorRecord(argsRef.current.scrollRef.current)
      if (pendingRevealWorktree && !keepForBots) {
        clearPendingRevealWorktreeId(pendingRevealWorktree)
      } else if (pendingRevealSidebarRow) {
        clearPendingRevealSidebarRow(pendingRevealSidebarRow)
      }
    }
    const scrollToReveal = (top: number, behavior: ScrollBehavior) =>
      virtualizer?.scrollToOffset(top, { behavior: behavior === 'smooth' ? 'smooth' : 'auto' })
    // Virtual indexing may leave a card clipped. Retry the DOM reveal after staging it.
    const stageRow = (targetIndex: number): void => {
      supersedeVirtualizedScrollAnchorRestore(argsRef.current.scrollRef.current)
      virtualizer?.scrollToIndex(targetIndex, { align: 'auto', behavior: 'auto' })
      if (isCurrent() && !retry()) {
        finish()
      }
    }

    const revealWorktree = () => {
      if (!pendingRevealWorktree || !isCurrent()) {
        return
      }
      const live = argsRef.current
      const { targetIndex, outcome } = resolveWorktree(live, pendingRevealWorktree)
      if (outcome === 'clear') {
        finish(isPendingBotsReveal(pendingRevealWorktree))
        return
      }
      if (outcome !== 'scroll-and-clear' || unfoldProjectsSectionForReveal(live) || !virtualizer) {
        return
      }
      const targetRow = live.renderRows[targetIndex]
      const container = live.scrollRef.current
      const revealedOption = container
        ? revealMountedWorktreeElement(
            container,
            pendingRevealWorktree.worktreeId,
            pendingRevealWorktree.behavior,
            getPreferredMountedWorktreeOptionId(container, targetRow, pendingRevealWorktree),
            markRevealScroll,
            scrollToReveal
          )
        : null
      if (revealedOption) {
        if (pendingRevealWorktree.highlight && isCurrent()) {
          const revealedRowKey =
            revealedOption.dataset.worktreeRowKey ?? getRenderRowSidebarKey(targetRow)
          if (revealedRowKey) {
            flashRevealedRow(revealedRowKey)
          }
        }
        if (pendingRevealWorktree.beginRename && isCurrent()) {
          appStoreActions.setRenamingWorktreeId({
            worktreeId: pendingRevealWorktree.worktreeId,
            rowKey: revealedOption.dataset.worktreeRowKey
          })
        }
        finish()
      } else {
        stageRow(targetIndex)
      }
    }
    const revealSidebarRow = () => {
      if (!pendingRevealSidebarRow || !isCurrent()) {
        return
      }
      const targetIndex = argsRef.current.renderRows.findIndex((row) =>
        rowKeyMatchesRenderRow(row, pendingRevealSidebarRow.rowKey)
      )
      if (targetIndex === -1) {
        if (!retry()) {
          finish()
          toastSidebarRowRevealMissing()
        }
        return
      }
      if (unfoldProjectsSectionForReveal(argsRef.current) || !virtualizer) {
        return
      }

      const container = argsRef.current.scrollRef.current
      const revealedElement = container
        ? revealMountedSidebarRowElement(
            container,
            pendingRevealSidebarRow.rowKey,
            pendingRevealSidebarRow.behavior,
            markRevealScroll,
            scrollToReveal
          )
        : null
      if (revealedElement) {
        if (pendingRevealSidebarRow.highlight && isCurrent()) {
          flashRevealedRow(pendingRevealSidebarRow.rowKey)
        }
        finish()
      } else {
        stageRow(targetIndex)
      }
    }
    schedulePendingRevealFrame(pendingRevealWorktree ? revealWorktree : revealSidebarRow)
    return () => {
      cancelled = true
      cancelPendingRevealFrames()
    }
  }, [
    pendingRevealWorktree,
    pendingRevealSidebarRow,
    args.agentSendTargetWorktreeId,
    args.groupBy,
    args.worktrees,
    args.folderWorkspaces,
    args.repoMap,
    args.prCache,
    args.worktreeLineageById,
    args.occurrencePlan,
    args.worktreeMap,
    renderRows,
    virtualizer,
    clearPendingRevealWorktreeId,
    clearPendingRevealSidebarRow,
    args.toggleGroup,
    args.collapsedGroups,
    args.defaultHostId,
    args.workspaceStatuses,
    args.settings,
    pinnedDisplayPolicy,
    args.projectGrouping,
    args.projectGroups,
    pendingRevealRetryTick,
    flashRevealedRow,
    markRevealScroll,
    schedulePendingRevealFrame,
    cancelPendingRevealFrames
  ])
}
