import { getTerminalNoticeLifetime } from '@/store/terminals/retirement/terminal-notice-lifetime'
import { captureNotificationTransportOwner } from '@/attention/notification-subject-owner'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { TerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import { restoreExpandedLayoutFrom } from '../layout/expand/expanded-pane-layout'
import { captureParkedTerminalPaneCandidates } from '../parking/output-watchers/terminal-parked-watcher-registry'
import { shouldDetachPaneTransportOnUnmount } from './pane-transport-unmount'
import { cancelQueuedTerminalPaneSplitRequests } from '../layout/split/terminal-pane-split-request-routing'
import {
  clearDeferredSplitPaneHandoff,
  discardDeferredSplitPaneHandoffsForTab,
  releaseDeferredSplitPaneHandoff,
  type DeferredSplitPaneHandoffHandle
} from '../layout/split/deferred-split-pane-handoff'
import { isTerminalTabPresent } from '@/store/terminals/retirement/terminal-tab-retirement'
import { clearTerminalFontSizeOverride } from '../appearance/terminal-font-size-overrides'
import { terminalSelectionCommentRuntime } from '../selection-comments/terminal-selection-comment-runtime'
import { terminalSelectionCommentStore } from '../selection-comments/terminal-selection-comment-store'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { e2eConfig } from '@/app-shell/startup/e2e-config'
import { useAppStore } from '@/store/index'

export function cleanupTerminalPaneMount(args: {
  manager: PaneManager
  deps: UseTerminalPaneLifecycleDeps
  refs: TerminalPaneLifecycleRefs
  deferredSplitHandoffs: Map<number, DeferredSplitPaneHandoffHandle>
  expandedStyleSnapshots: Map<HTMLElement, { display: string; flex: string }>
  unregisterRuntimeTab: () => void
  cancelResize: () => void
}): void {
  const {
    manager,
    deps,
    refs,
    deferredSplitHandoffs,
    expandedStyleSnapshots,
    unregisterRuntimeTab,
    cancelResize
  } = args
  const { tabId, worktreeId, managerRef, paneTransportsRef, panePtyBindingsRef } = deps
  const currentStore = useAppStore.getState()
  const currentWorktreeTabs = currentStore.tabsByWorktree[worktreeId]
  // Cancel queued splits by original worktree even if the tab moved buckets.
  const tabRemainsInWorktree = Boolean(
    currentWorktreeTabs?.some((candidate) => candidate.id === tabId)
  )
  if (!tabRemainsInWorktree) {
    cancelQueuedTerminalPaneSplitRequests(tabId, worktreeId)
  }
  // Global ownership permits handoff across the bucket gap before a rehomed surface mounts, including deferred splits without PTY IDs.
  const tabStillExists = isTerminalTabPresent(currentStore, tabId)
  unregisterRuntimeTab()
  cancelResize()
  restoreExpandedLayoutFrom(expandedStyleSnapshots)
  disposeAll(refs.linkProviderDisposablesRef.current)
  disposeAll(refs.terminalHandleLinkDisposablesRef.current)
  disposeAll(refs.linkifierClickPrimingDisposablesRef.current)
  for (const gesture of refs.linkPointerGesturesRef.current.values()) {
    gesture.dispose()
  }
  refs.linkPointerGesturesRef.current.clear()
  disposeAll(refs.fileLinkClickFallbackDisposablesRef.current)
  disposeAll(refs.httpLinkClickFallbackDisposablesRef.current)
  disposeAll(refs.selectionDisposablesRef.current)
  disposeAll(refs.nativeCopyDisposablesRef.current)
  for (const timer of refs.selectionCaptureTimersRef.current.values()) {
    window.clearTimeout(timer)
  }
  refs.selectionCaptureTimersRef.current.clear()
  disposeAll(refs.osc52DisposablesRef.current)
  disposeAll(refs.osc7DisposablesRef.current)
  disposeAll(refs.mouseHideDisposablesRef.current)
  disposeAll(refs.imeCompositionDisposablesRef.current)
  disposeAll(refs.imeNativeTextForwarderDisposablesRef.current)

  captureParkedTerminalPaneCandidates(
    tabId,
    worktreeId,
    manager.getPanes().map((pane) => {
      const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId() ?? null
      const binding = panePtyBindingsRef.current.get(pane.id) as
        | { isUntouchedFreshSpawnPty?: (candidate: string) => boolean }
        | undefined
      const noticePtyId =
        ptyId ?? currentStore.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[pane.leafId]
      return {
        noticeLifetime: noticePtyId ? getTerminalNoticeLifetime(noticePtyId) : undefined,
        ptyId,
        workspaceOwner: captureNotificationTransportOwner(paneTransportsRef.current.get(pane.id)),
        paneId: pane.id,
        leafId: pane.leafId,
        drivesTabTitle: manager.getActivePane()?.id === pane.id,
        untouchedFreshSpawn: ptyId !== null && (binding?.isUntouchedFreshSpawnPty?.(ptyId) ?? false)
      }
    })
  )
  for (const [paneId, transport] of paneTransportsRef.current) {
    const ptyId = transport.getPtyId()
    const deferredSplitHandoff = deferredSplitHandoffs.get(paneId)
    const keepsHandoff = tabStillExists && !ptyId
    if (deferredSplitHandoff && !keepsHandoff) {
      clearDeferredSplitPaneHandoff(deferredSplitHandoff)
    }
    if (
      shouldDetachPaneTransportOnUnmount({
        tabStillExists,
        tabId,
        ptyId,
        worktreeTabs: currentWorktreeTabs
      })
    ) {
      transport.detach?.({ preserveExitObserver: false })
    } else {
      transport.destroy?.()
    }
    if (deferredSplitHandoff && keepsHandoff) {
      // Retain only transient launch identity across whole-tab remounts, with the input `destroy` hands over.
      releaseDeferredSplitPaneHandoff(deferredSplitHandoff)
    }
    deferredSplitHandoffs.delete(paneId)
  }
  if (!tabStillExists) {
    // Cleanup also covers transports removed by a racing close.
    discardDeferredSplitPaneHandoffsForTab(tabId)
    for (const pane of manager.getPanes()) {
      const disposedPaneKey = makePaneKey(tabId, pane.leafId)
      clearTerminalFontSizeOverride(pane.leafId)
      terminalSelectionCommentStore.disposeTerminal(disposedPaneKey)
      terminalSelectionCommentRuntime.disposeTerminal(disposedPaneKey)
    }
  }
  for (const binding of panePtyBindingsRef.current.values()) {
    binding.dispose()
  }
  panePtyBindingsRef.current.clear()
  paneTransportsRef.current.clear()
  manager.destroy()
  managerRef.current = null
  if (e2eConfig.exposeStore && window.__paneManagers?.get(tabId) === manager) {
    window.__paneManagers.delete(tabId)
  }
  deps.setTabPaneExpanded(tabId, false)
  deps.setTabCanExpandPane(tabId, false)
}

function disposeAll(map: Map<number, { dispose: () => void }>): void {
  for (const disposable of map.values()) {
    disposable.dispose()
  }
  map.clear()
}
