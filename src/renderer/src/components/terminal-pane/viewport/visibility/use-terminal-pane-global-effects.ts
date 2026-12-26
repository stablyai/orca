import { useRendererPtyVisibilityClaims } from '../../pty-transport/delivery/use-renderer-pty-visibility-claims'
import { useActiveRendererPty } from '../../pty-transport/delivery/use-active-renderer-pty'
import { syncPaneOutputCadences } from '../../pty-transport/renderer-active-pty'
import { useTerminalPaneExpandEvent } from '../../layout/expand/use-terminal-pane-expand-event'
import { useTerminalPaneFocusEvent } from '../../input/focus/use-terminal-pane-focus-event'
import { useTerminalProgrammaticPasteEvent } from '../../input/paste/use-terminal-programmatic-paste-event'
import { useTerminalDictationInsertEvent } from '../../input/paste/use-terminal-dictation-insert-event'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { SchedulePanePrewarm } from '@/lib/pane-manager/terminal-rendering/pane-webgl-prewarm'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { IDisposable } from '@xterm/xterm'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTerminalScrollVisibilityMemory } from './use-terminal-scroll-visibility-memory'
import { useTerminalContainerFitSync } from '../use-terminal-container-fit-sync'
import {
  hideTerminalVisibility,
  resumeTerminalVisibility,
  type TerminalHiddenReason
} from './terminal-visibility-resume'
import { useTerminalWindowWakeRecovery } from './use-terminal-window-wake-recovery'
import {
  forgetHiddenWorktreeSurface,
  noteWorktreeSurfaceVisibility
} from '@/lib/pane-manager/terminal-rendering/hidden-worktree-webgl-budget'
import { activePaneIsCoveredByNativeChat } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import {
  canLightResumePaneRendering,
  finishHiddenPanePrewarm,
  preparePanesForVisibleLayout
} from '@/lib/pane-manager/terminal-rendering/pane-rendering-control'
import {
  getHeldTerminalPrewarmWorktrees,
  subscribeHeldTerminalPrewarmWorktrees
} from '../../../terminal/worktree-prewarm/terminal-worktree-prewarm'

type UseTerminalPaneGlobalEffectsArgs = {
  tabId: string
  worktreeId?: string
  cwd?: string
  isActive: boolean
  isVisible: boolean
  isChatViewMode?: boolean
  isWorktreeActive?: boolean
  isSyncFitEnabled: boolean
  /** Keep WebGL attached in a laid-out hidden host so a likely reveal skips context and atlas setup. */
  warmRendererWhileHidden?: SchedulePanePrewarm
  paneCount: number
  terminalManager: PaneManager | null
  managerRef: React.RefObject<PaneManager | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  panePtyBindingsRef?: React.RefObject<Map<number, IDisposable>>
  isActiveRef: React.RefObject<boolean>
  isVisibleRef: React.RefObject<boolean>
  expandedPaneIdRef: React.RefObject<number | null>
  toggleExpandPane: (paneId: number) => void
  persistLayoutSnapshot: () => void
}

export function useTerminalPaneGlobalEffects({
  tabId,
  worktreeId,
  isActive,
  isVisible,
  isChatViewMode = false,
  isWorktreeActive = isVisible,
  isSyncFitEnabled,
  warmRendererWhileHidden,
  paneCount,
  managerRef,
  terminalManager,
  containerRef,
  paneTransportsRef,
  panePtyBindingsRef,
  isActiveRef,
  isVisibleRef,
  expandedPaneIdRef,
  toggleExpandPane,
  persistLayoutSnapshot
}: UseTerminalPaneGlobalEffectsArgs): void {
  // Start true so initially hidden panes suspend the WebGL context openTerminal creates instead of exhausting Chromium’s context budget.
  const previousManagerRef = useRef<PaneManager | null>(null)
  const wasVisibleRef = useRef(true)
  const wasWorktreeActiveRef = useRef(isWorktreeActive)
  const wasChatViewRef = useRef(isChatViewMode)
  const hasCompletedVisibleResumeRef = useRef(false)
  const renderingSuspendedByVisibilityRef = useRef(false)
  const hiddenReasonRef = useRef<TerminalHiddenReason | null>(null)
  const warmedWhileHiddenRef = useRef(false)
  const speculativeRetentionUnsubRef = useRef<(() => void) | null>(null)
  const clearSpeculativeRetentionWatch = (): void => {
    speculativeRetentionUnsubRef.current?.()
    speculativeRetentionUnsubRef.current = null
  }
  const rendererVisible = isVisible && isWorktreeActive
  // Watch leaf → PTY rebinds even without activity/visibility changes so main grants the live PTY its interactive reserve.
  const activeLeafPtyId = useAppStoreKey('terminalLayoutsByTabId', (terminalLayoutsByTabId) => {
    const layout = terminalLayoutsByTabId[tabId]
    const activeLeafId = layout?.activeLeafId
    return activeLeafId ? (layout.ptyIdsByLeafId?.[activeLeafId] ?? null) : null
  })
  const {
    captureViewportPositions,
    withSuppressedScrollTracking,
    applyPendingFollowOutputRequests,
    scheduleFollowOutputIfNeeded
  } = useTerminalScrollVisibilityMemory({
    terminalManager,
    managerRef,
    isVisibleRef,
    visibleResumeCompleteRef: wasVisibleRef,
    paneCount
  })
  useTerminalContainerFitSync({
    isVisible: rendererVisible,
    isSyncFitEnabled,
    managerRef,
    containerRef
  })
  useTerminalWindowWakeRecovery({
    isVisible: rendererVisible,
    managerRef,
    isVisibleRef,
    panePtyBindingsRef
  })

  useRendererPtyVisibilityClaims({ terminalManager, paneTransportsRef, rendererVisible })

  // Run before paint and before passive hide effects: clear hidden surface attribute first so preparePanesForVisibleLayout
  // promotes measured hidden prewarms synchronously before paint, then update worktree-surface releasability.
  useLayoutEffect(() => {
    const container = containerRef.current
    if (container) {
      container.toggleAttribute('data-worktree-surface-hidden', !isWorktreeActive)
    }
    const manager = managerRef.current
    if (rendererVisible && terminalManager && manager === terminalManager) {
      // Clear speculative neighbor lease watch before passive effects release the prewarm lease on activation.
      clearSpeculativeRetentionWatch()
      isVisibleRef.current = true
      preparePanesForVisibleLayout((visit) => manager.forEachInternalPane(visit), manager)
    }
    if (container) {
      noteWorktreeSurfaceVisibility(
        container,
        isWorktreeActive || Boolean(warmRendererWhileHidden) || isSyncFitEnabled
      )
    }
  }, [
    containerRef,
    isSyncFitEnabled,
    isVisibleRef,
    isWorktreeActive,
    managerRef,
    rendererVisible,
    terminalManager,
    warmRendererWhileHidden
  ])

  useEffect(() => {
    const manager = managerRef.current
    if (!terminalManager || manager !== terminalManager) {
      return
    }
    if (previousManagerRef.current !== manager) {
      clearSpeculativeRetentionWatch()
      previousManagerRef.current = manager
      wasVisibleRef.current = true
      wasWorktreeActiveRef.current = isWorktreeActive
      hasCompletedVisibleResumeRef.current = false
      renderingSuspendedByVisibilityRef.current = false
      hiddenReasonRef.current = null
      warmedWhileHiddenRef.current = false
    }
    manager.setAtlasRecoveryVisible?.(rendererVisible)
    const container = containerRef.current
    const wasVisible = wasVisibleRef.current
    const wasWorktreeActive = wasWorktreeActiveRef.current
    const chatViewChanged = wasChatViewRef.current !== isChatViewMode
    wasChatViewRef.current = isChatViewMode
    isActiveRef.current = isActive
    isVisibleRef.current = rendererVisible
    if (rendererVisible) {
      clearSpeculativeRetentionWatch()
      const shouldUseLightTabResume =
        isWorktreeActive &&
        hasCompletedVisibleResumeRef.current &&
        !renderingSuspendedByVisibilityRef.current &&
        (wasVisible ||
          (hiddenReasonRef.current === 'tab' &&
            canLightResumePaneRendering((visit) => manager.forEachInternalPane(visit))))
      resumeTerminalVisibility({
        manager,
        isActive,
        // Tab-wide chat covers only its chat leaf; active split terminals still need reveal focus.
        isChatViewMode: isChatViewMode && activePaneIsCoveredByNativeChat(manager),
        chatViewChanged,
        wasVisible,
        shouldUseLightTabResume,
        captureViewportPositions,
        withSuppressedScrollTracking
      })
      renderingSuspendedByVisibilityRef.current = false
      wasVisibleRef.current = true
      wasWorktreeActiveRef.current = isWorktreeActive
      hasCompletedVisibleResumeRef.current = true
      hiddenReasonRef.current = null
      warmedWhileHiddenRef.current = false
      applyPendingFollowOutputRequests()
      return
    }
    if (warmRendererWhileHidden && isWorktreeActive === false) {
      clearSpeculativeRetentionWatch()
      if (wasVisible || wasWorktreeActive) {
        hideTerminalVisibility({
          manager,
          wasVisible,
          wasWorktreeActive,
          isWorktreeActive,
          hasCompletedVisibleResume: hasCompletedVisibleResumeRef.current,
          captureViewportPositions
        })
      }
      warmedWhileHiddenRef.current = true
      renderingSuspendedByVisibilityRef.current = true
      hiddenReasonRef.current = 'surface'
      wasVisibleRef.current = false
      wasWorktreeActiveRef.current = isWorktreeActive
      return warmRendererWhileHidden(tabId, manager)
    }
    if (warmedWhileHiddenRef.current) {
      clearSpeculativeRetentionWatch()
      warmedWhileHiddenRef.current = false
      const keepLeased = Boolean(worktreeId && getHeldTerminalPrewarmWorktrees().has(worktreeId))
      finishHiddenPanePrewarm(manager, keepLeased)
      if (keepLeased && worktreeId) {
        speculativeRetentionUnsubRef.current = subscribeHeldTerminalPrewarmWorktrees(() => {
          if (getHeldTerminalPrewarmWorktrees().has(worktreeId)) {
            return
          }
          clearSpeculativeRetentionWatch()
          if (!isVisibleRef.current && managerRef.current === manager) {
            finishHiddenPanePrewarm(manager, false)
          }
        })
      }
      hiddenReasonRef.current = 'surface'
      wasVisibleRef.current = false
      wasWorktreeActiveRef.current = isWorktreeActive
      return
    }
    const hiddenState = hideTerminalVisibility({
      manager,
      wasVisible,
      wasWorktreeActive,
      isWorktreeActive,
      hasCompletedVisibleResume: hasCompletedVisibleResumeRef.current,
      captureViewportPositions
    })
    renderingSuspendedByVisibilityRef.current =
      renderingSuspendedByVisibilityRef.current || hiddenState.renderingSuspended
    hiddenReasonRef.current = hiddenState.hiddenReason

    wasVisibleRef.current = false
    wasWorktreeActiveRef.current = isWorktreeActive
    return () => {
      if (container && !container.isConnected) {
        forgetHiddenWorktreeSurface(container)
      }
    }
  }, [
    isActive,
    isChatViewMode,
    isWorktreeActive,
    rendererVisible,
    warmRendererWhileHidden,
    applyPendingFollowOutputRequests,
    captureViewportPositions,
    containerRef,
    isActiveRef,
    isVisibleRef,
    managerRef,
    terminalManager,
    withSuppressedScrollTracking,
    tabId,
    worktreeId
  ])

  useEffect(() => clearSpeculativeRetentionWatch, [])

  useEffect(() => {
    if (terminalManager && managerRef.current === terminalManager && panePtyBindingsRef) {
      syncPaneOutputCadences(panePtyBindingsRef.current)
    }
  }, [terminalManager, managerRef, isActive, panePtyBindingsRef])

  useActiveRendererPty({ isActive, isVisible, isWorktreeActive, activeLeafPtyId })

  useTerminalPaneExpandEvent({ tabId, managerRef, toggleExpandPane })

  useTerminalPaneFocusEvent({
    tabId,
    managerRef,
    scheduleFollowOutputIfNeeded,
    expandedPaneIdRef,
    toggleExpandPane,
    persistLayoutSnapshot
  })

  useTerminalProgrammaticPasteEvent({ tabId, managerRef, paneTransportsRef })

  useTerminalDictationInsertEvent({ isActiveRef, managerRef, paneTransportsRef, tabId, worktreeId })
}
