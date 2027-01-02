import type { WorktreeJumpPaletteLocalState } from './state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteTaskUrl } from './tasks/use-worktree-jump-palette-task-url'
import type { WorktreeJumpPaletteFilter } from './results/use-worktree-jump-palette-filter'
import type { WorktreeJumpPaletteWorktrees } from './workspaces/use-worktree-jump-palette-worktrees'
import type { WorktreeJumpPaletteOpenTabs } from './tabs/use-worktree-jump-palette-open-tabs'
import type { WorktreeJumpPaletteRecentTabs } from './tabs/use-worktree-jump-palette-recent-tabs'
import type { WorktreeJumpPaletteProjectTargets } from './workspaces/use-worktree-jump-palette-project-targets'
import type { WorktreeJumpPaletteQuickActions } from './workspaces/use-worktree-jump-palette-quick-actions'
import type { WorktreeJumpPaletteChatHistory } from './results/use-worktree-jump-palette-chat-history'
import type { WorktreeJumpPaletteSections } from './results/use-worktree-jump-palette-sections'
import type { WorktreeJumpPaletteListEntries } from './results/use-worktree-jump-palette-list-entries'
import type { WorktreeJumpPaletteSelectionLifecycle } from './selection/use-worktree-jump-palette-selection-lifecycle'

/** The fields the palette view reads from each hook; add one here when a row or the surface needs it. */
export function pickPaletteViewFields({
  localState,
  taskUrl,
  filter,
  worktrees,
  openTabs,
  recentTabs,
  projectTargets,
  quickActions,
  chatHistory,
  sections,
  listEntries,
  selectionLifecycle
}: {
  localState: WorktreeJumpPaletteLocalState
  taskUrl: WorktreeJumpPaletteTaskUrl
  filter: WorktreeJumpPaletteFilter
  worktrees: WorktreeJumpPaletteWorktrees
  openTabs: WorktreeJumpPaletteOpenTabs
  recentTabs: WorktreeJumpPaletteRecentTabs
  projectTargets: WorktreeJumpPaletteProjectTargets
  quickActions: WorktreeJumpPaletteQuickActions
  chatHistory: WorktreeJumpPaletteChatHistory
  sections: WorktreeJumpPaletteSections
  listEntries: WorktreeJumpPaletteListEntries
  selectionLifecycle: WorktreeJumpPaletteSelectionLifecycle
}) {
  return {
    openSession: localState.openSession,
    openingKey: localState.openingKey,
    setSettingsState: localState.setSettingsState,
    includesSettings: localState.includesSettings,
    query: localState.query,
    scope: localState.scope,
    deferredQuery: localState.deferredQuery,
    revealSearchNow: localState.revealSearchNow,
    paletteSearchQuery: localState.paletteSearchQuery,
    selectedItemId: localState.selectedItemId,
    explicitSelectionRef: localState.explicitSelectionRef,
    filterSelection: localState.filterSelection,
    setFilter: (next: typeof filter.picker.selection) =>
      localState.setFilter(filter.picker.change(next)),
    dialogElement: localState.dialogElement,
    listRef: localState.listRef,
    inputRef: localState.inputRef,
    linearIssueUrlIntent: taskUrl.linearIssueUrlIntent,
    taskUrlCreatePreview: taskUrl.taskUrlCreatePreview,
    currentLinearIssuePreview: taskUrl.currentLinearIssuePreview,
    showLinearLoadingFeedback: taskUrl.showLinearLoadingFeedback,
    repoMap: filter.repoMap,
    repoByHostIdentity: filter.repoByHostIdentity,
    hostOptions: filter.hostOptions,
    filterModel: filter.filterModel,
    filter: filter.picker.selection,
    filterActive: filter.filterActive,
    hostFilterActive: filter.hostFilterActive,
    hasQuery: worktrees.hasQuery,
    filterHiddenIdentities: worktrees.filterHiddenIdentities,
    isLoading: worktrees.isLoading,
    resolveWorktree: worktrees.resolveWorktree,
    worktreeItems: openTabs.worktreeItems,
    openTabItems: chatHistory.openTabItems,
    chatHistory: chatHistory.chatHistory,
    messageSearch: chatHistory.messageSearch,
    recentTabRowByItem: recentTabs.recentTabRowByItem,
    hasAnyProjectSearchCandidates: projectTargets.hasAnyProjectSearchCandidates,
    projectTargetItems: projectTargets.projectTargetItems,
    buildQuickActionContext: quickActions.buildQuickActionContext,
    middleItems: quickActions.middleItems,
    extraSections: chatHistory.extraSections,
    recentTabShortcutIndexByItem: sections.recentTabShortcutIndexByItem,
    digitShortcutModifiers: sections.digitShortcutModifiers,
    createWorktreeName: sections.createWorktreeName,
    showCreateAction: sections.showCreateAction,
    listEntries: listEntries.listEntries,
    listEntryRenderKeys: listEntries.listEntryRenderKeys,
    selectableItems: listEntries.selectableItems,
    hasAnyWorktrees: selectionLifecycle.hasAnyWorktrees,
    hasAnySearchableWorktrees: selectionLifecycle.hasAnySearchableWorktrees,
    hasAnyOpenTabs: selectionLifecycle.hasAnyOpenTabs,
    hasAnyMiddleResults: selectionLifecycle.hasAnyMiddleResults,
    tabsReady: selectionLifecycle.tabsReady,
    missingExplicitItemId: selectionLifecycle.missingExplicitItemId,
    commandSelectedItemId: selectionLifecycle.commandSelectedItemId,
    selectExplicitly: selectionLifecycle.selectExplicitly,
    handleOpenChange: selectionLifecycle.handleOpenChange
  }
}
