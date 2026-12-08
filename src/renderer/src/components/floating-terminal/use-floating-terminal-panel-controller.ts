import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { toVisibleTabType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { createFloatingTerminalPanelFocusSelector } from './state/floating-terminal-panel-inputs'
import { resolveFloatingWorkspaceSurfaceModel } from './workspace/floating-workspace-surface-model'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceInSettings } from '../../../../shared/settings/floating-workspace-cohort'
import { useContextualTour } from '@/components/contextual-tours/use-contextual-tour'
import { createFloatingTerminalPanelDragActions } from './geometry/floating-terminal-panel-drag-actions'
import type { FloatingTerminalPanelProps } from './state/floating-terminal-panel-types'
import { floatingTerminalCreateActions } from './workspace/use-floating-terminal-create-actions'
import { useFloatingTerminalFocusLifecycle } from './focus/use-floating-terminal-focus-lifecycle'
import { useFloatingTerminalGlobalShortcutListeners } from './shortcuts/use-floating-terminal-global-shortcut-listeners'
import { useFloatingTerminalGuestBridge } from './workspace/use-floating-terminal-guest-bridge'
import { useFloatingTerminalInitialFocusEffects } from './focus/use-floating-terminal-initial-focus-effects'
import { useFloatingTerminalOrchestrationDismissal } from './orchestration/use-floating-terminal-orchestration-dismissal'
import { useFloatingTerminalOrchestrationVisibility } from './orchestration/use-floating-terminal-orchestration-visibility'
import { useFloatingTerminalPanelFocusReclaim } from './focus/use-floating-terminal-panel-focus-reclaim'
import { useFloatingTerminalPanelGeometry } from './geometry/use-floating-terminal-panel-geometry'
import { useFloatingTerminalPanelLocalState } from './state/use-floating-terminal-panel-local-state'
import { useFloatingTerminalPanelMaximize } from './geometry/use-floating-terminal-panel-maximize'
import { useFloatingTerminalPanelShortcuts } from './shortcuts/use-floating-terminal-panel-shortcuts'
import { useFloatingTerminalPanelStoreState } from './state/use-floating-terminal-panel-store-state'
import { useFloatingTerminalShortcutDetails } from './shortcuts/use-floating-terminal-shortcut-details'

export function useFloatingTerminalPanelController({
  open,
  onOpenChange,
  tourInteractionSnapshot
}: FloatingTerminalPanelProps) {
  const storeState = useFloatingTerminalPanelStoreState()
  const shortcutDetails = useFloatingTerminalShortcutDetails()
  const localState = useFloatingTerminalPanelLocalState()
  const surface = useAppStore(useShallow(resolveFloatingWorkspaceSurfaceModel))
  const [selectFocus] = useState(createFloatingTerminalPanelFocusSelector)
  const {
    activeTabId = null,
    activeTabEntityId = null,
    activeTabContentType = null
  } = useAppStore((state) =>
    selectFocus(state, open, surface.kind === 'workspace' ? surface.focusedGroupId : undefined)
  )
  const activeTerminalId = activeTabContentType === 'terminal' ? activeTabEntityId : null
  const activeTabType = activeTabContentType ? toVisibleTabType(activeTabContentType) : null
  const hasVisibleFloatingTabs = surface.kind === 'workspace'

  // New profiles never see Floating Workspace in Settings, so an implicit open must not tour it.
  const tourEligible = useAppStore((state) => isFloatingWorkspaceInSettings(state.settings))
  useContextualTour('floating-workspace', open && tourEligible, 'floating_workspace_visible', {
    recordFeatureInteraction: tourInteractionSnapshot?.recordFeatureInteractionForTour ?? false,
    featureInteractionPersisted: tourInteractionSnapshot?.persisted,
    wasFeaturePreviouslyInteracted: tourInteractionSnapshot?.wasPreviouslyInteracted
  })

  // Subscribe by array reference so unrelated store writes never scan floating tabs, and skip scanning while open.
  const floatingUnifiedTabs = useAppStore((state) =>
    open ? undefined : state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  )
  const floatingTerminalTabs = useAppStore((state) =>
    open ? undefined : state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  )
  const hasNonBrowserFloatingTab = useMemo(
    () =>
      !open &&
      ((floatingTerminalTabs?.length ?? 0) > 0 ||
        (floatingUnifiedTabs?.some((tab) => tab.contentType !== 'browser') ?? false)),
    [open, floatingTerminalTabs, floatingUnifiedTabs]
  )
  const geometry = useFloatingTerminalPanelGeometry({
    ...storeState,
    ...localState,
    needsTerminalCwd: open || hasNonBrowserFloatingTab
  })
  useFloatingTerminalInitialFocusEffects({
    ...localState,
    activeTerminalId,
    hasVisibleFloatingTabs,
    open
  })
  const orchestrationVisibility = useFloatingTerminalOrchestrationVisibility({
    ...localState,
    open
  })
  const focusReclaim = useFloatingTerminalPanelFocusReclaim({
    ...localState,
    hasVisibleFloatingTabs
  })
  const maximize = useFloatingTerminalPanelMaximize({ ...storeState, ...localState, open })
  const shortcuts = useFloatingTerminalPanelShortcuts({
    ...localState,
    activeTabId,
    activeTabContentType,
    ...maximize,
    open,
    onOpenChange
  })
  useFloatingTerminalGlobalShortcutListeners({ ...localState, ...shortcuts, open })
  useFloatingTerminalGuestBridge(open)
  useFloatingTerminalFocusLifecycle({ ...localState, activeTerminalId, open })
  const dragActions = createFloatingTerminalPanelDragActions({
    ...localState,
    ...geometry,
    ...focusReclaim,
    ...maximize
  })
  const orchestrationDismissal = useFloatingTerminalOrchestrationDismissal(localState)
  const { dragRef } = localState
  const { commitUserBounds } = geometry
  // A drag the panel closed under never sees its release; finish it so reopening starts clean.
  useEffect(() => {
    const drag = dragRef.current
    if (open || !drag) {
      return
    }
    dragRef.current = null
    if (drag.moved) {
      commitUserBounds()
    }
  }, [commitUserBounds, dragRef, open])

  return {
    open,
    onOpenChange,
    ...storeState,
    ...shortcutDetails,
    ...localState,
    surface,
    activeTabType,
    ...geometry,
    ...orchestrationVisibility,
    ...floatingTerminalCreateActions,
    ...focusReclaim,
    ...maximize,
    ...shortcuts,
    ...dragActions,
    ...orchestrationDismissal
  }
}
