import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceInSettings } from '../../../../shared/settings/floating-workspace-cohort'
import { useContextualTour } from '@/components/contextual-tours/use-contextual-tour'
import { createFloatingTerminalPanelDragActions } from './geometry/floating-terminal-panel-drag-actions'
import type { FloatingTerminalPanelProps } from './state/floating-terminal-panel-types'
import { useFloatingTerminalCloseActions } from './workspace/use-floating-terminal-close-actions'
import { floatingWorkspaceTabCreationCommands } from './workspace/floating-workspace-tab-creation'
import { useFloatingTerminalFocusLifecycle } from './focus/use-floating-terminal-focus-lifecycle'
import { useFloatingTerminalGlobalShortcutListeners } from './shortcuts/use-floating-terminal-global-shortcut-listeners'
import { useFloatingTerminalGuestBridge } from './workspace/use-floating-terminal-guest-bridge'
import { useFloatingTerminalInitialFocusEffects } from './focus/use-floating-terminal-initial-focus-effects'
import { useFloatingTerminalOrchestrationDismissal } from './orchestration/use-floating-terminal-orchestration-dismissal'
import { useFloatingTerminalOrchestrationVisibility } from './orchestration/use-floating-terminal-orchestration-visibility'
import { useFloatingTerminalPanelFocusReclaim } from './focus/use-floating-terminal-panel-focus-reclaim'
import { useFloatingTerminalPanelGeometry } from './geometry/use-floating-terminal-panel-geometry'
import { useFloatingWorkspaceChromeModel } from './workspace/use-floating-workspace-chrome-model'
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
  const items = useFloatingWorkspaceChromeModel(open)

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
    needsTerminalCwd: open || hasNonBrowserFloatingTab,
    needsMarkdownCwd: open
  })
  useFloatingTerminalInitialFocusEffects({ ...items, ...localState, open })
  const orchestrationVisibility = useFloatingTerminalOrchestrationVisibility({
    ...localState,
    open
  })
  const createActions = useMemo(
    () => floatingWorkspaceTabCreationCommands(items.groupId, localState.markdownCwd),
    [items.groupId, localState.markdownCwd]
  )
  const closeActions = useFloatingTerminalCloseActions(items.groupTabs)
  const focusReclaim = useFloatingTerminalPanelFocusReclaim({
    ...storeState,
    ...localState,
    ...items
  })
  const maximize = useFloatingTerminalPanelMaximize({ ...storeState, ...localState, open })
  const shortcuts = useFloatingTerminalPanelShortcuts({
    ...localState,
    ...items,
    ...createActions,
    ...closeActions,
    ...maximize,
    open,
    onOpenChange
  })
  useFloatingTerminalGlobalShortcutListeners({ ...localState, ...shortcuts, open })
  useFloatingTerminalGuestBridge({ ...shortcuts, open })
  useFloatingTerminalFocusLifecycle({ ...localState, ...items, open })
  const dragActions = createFloatingTerminalPanelDragActions({
    ...localState,
    ...geometry,
    ...focusReclaim,
    ...maximize
  })
  const orchestrationDismissal = useFloatingTerminalOrchestrationDismissal(localState)

  return {
    open,
    onOpenChange,
    ...storeState,
    ...shortcutDetails,
    ...localState,
    ...items,
    ...geometry,
    ...orchestrationVisibility,
    ...createActions,
    ...closeActions,
    ...focusReclaim,
    ...maximize,
    ...shortcuts,
    ...dragActions,
    ...orchestrationDismissal
  }
}
