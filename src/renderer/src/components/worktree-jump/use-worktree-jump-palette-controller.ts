import { useWorktreeJumpPaletteStoreState } from './state/use-worktree-jump-palette-store-state'
import { useWorktreeJumpPaletteTypedQuery } from './state/use-worktree-jump-palette-typed-query'
import { useWorktreeJumpPaletteLocalState } from './state/use-worktree-jump-palette-local-state'
import { useWorktreeJumpPaletteFilter } from './results/use-worktree-jump-palette-filter'
import { useWorktreeJumpPaletteWorktrees } from './workspaces/use-worktree-jump-palette-worktrees'
import { useWorktreeJumpPaletteOpenTabs } from './tabs/use-worktree-jump-palette-open-tabs'
import { useWorktreeJumpPaletteRecentTabs } from './tabs/use-worktree-jump-palette-recent-tabs'
import { useWorktreeJumpPaletteProjectTargets } from './workspaces/use-worktree-jump-palette-project-targets'
import { useWorktreeJumpPaletteQuickActions } from './workspaces/use-worktree-jump-palette-quick-actions'
import { useWorktreeJumpPaletteExtraResults } from './results/use-worktree-jump-palette-extra-results'
import { useWorktreeJumpPaletteChatHistory } from './results/use-worktree-jump-palette-chat-history'
import { usePaintedChatHistory } from './results/use-painted-chat-history'
import { useWorktreeJumpPaletteSections } from './results/use-worktree-jump-palette-sections'
import { useWorktreeJumpPaletteListEntries } from './results/use-worktree-jump-palette-list-entries'
import { useWorktreeJumpPaletteSelectionLifecycle } from './selection/use-worktree-jump-palette-selection-lifecycle'
import { useWorktreeJumpPaletteSelectionActions } from './selection/use-worktree-jump-palette-selection-actions'
import { useWorktreeJumpPaletteCreateAction } from './workspaces/use-worktree-jump-palette-create-action'
import { useWorktreeJumpPaletteTaskSearch } from './tasks/use-worktree-jump-palette-task-search'
import { useWorktreeJumpPaletteTaskUrl } from './tasks/use-worktree-jump-palette-task-url'
import { useWorktreeJumpPaletteBotScope } from './use-worktree-jump-palette-bot-scope'
import { useWorktreeJumpPaletteBotScopeEntries } from './worktree-jump-palette-bot-scope-entries'
import { useWorkspaceEmojiShortcodeInput } from '@/components/workspace-emoji/useWorkspaceEmojiShortcodeInput'
import { usePaletteSearchEvaluationContext } from '@/lib/workspace/search/palette/use-palette-search-evaluation-context'
import type { WorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { pickPaletteViewFields } from './palette-view-fields'
import { useMemo, useState } from 'react'

export function useWorktreeJumpPaletteController({
  visible,
  lingering,
  paintReady,
  revealResultsNow,
  createLookupGuard
}: {
  visible: boolean
  lingering: boolean
  paintReady: boolean
  revealResultsNow: () => void
  createLookupGuard: WorktreePaletteRequestGuard
}) {
  const localState = useWorktreeJumpPaletteLocalState({ createLookupGuard })
  // Showing only bots, every other section keeps the inputs it had, so none of its work reruns.
  const scoped = localState.scope === 'bots'
  const storeState = useWorktreeJumpPaletteStoreState({
    visible,
    lingering,
    paintReady,
    settingsState: localState.settingsState,
    includesSettings: localState.includesSettings
  })
  const othersLocal = scoped
    ? {
        ...localState,
        query: localState.scopeHeldQuery,
        deferredQuery: localState.scopeHeldQuery,
        paletteSearchQuery: localState.scopeHeldQuery.trim(),
        createWorktreeName: ''
      }
    : localState
  const paletteEvaluationSnapshot = useMemo(
    () => ({
      query: othersLocal.paletteSearchQuery,
      agentStatus: storeState.agentStatusByPaneKey,
      worktrees: storeState.workspaces,
      browserPages: storeState.browserPagesByWorkspace,
      browserWorkspaces: storeState.browserTabsByWorktree,
      openFiles: storeState.openFiles,
      sleepingAgents: storeState.sleepingAgentSessionsByPaneKey,
      unifiedTabs: storeState.unifiedTabsByWorktree,
      visible
    }),
    [
      othersLocal.paletteSearchQuery,
      storeState.agentStatusByPaneKey,
      storeState.workspaces,
      storeState.browserPagesByWorkspace,
      storeState.browserTabsByWorktree,
      storeState.openFiles,
      storeState.sleepingAgentSessionsByPaneKey,
      storeState.unifiedTabsByWorktree,
      visible
    ]
  )
  const paletteSearchContext = usePaletteSearchEvaluationContext(paletteEvaluationSnapshot)
  const evaluation = { paletteSearchContext }
  const taskUrl = useWorktreeJumpPaletteTaskUrl({
    openSession: localState.openSession,
    createWorktreeName: othersLocal.createWorktreeName,
    taskSourceUrl: localState.taskSourceUrl,
    createLookupGuard
  })
  const filter = useWorktreeJumpPaletteFilter({ ...storeState, ...localState })
  // Showing only bots, task search is off: pending and debounced requests abort and no status shows.
  const taskSearch = useWorktreeJumpPaletteTaskSearch({
    ...storeState,
    ...othersLocal,
    ...filter,
    visible: visible && !scoped
  })
  const worktrees = useWorktreeJumpPaletteWorktrees({
    ...storeState,
    ...othersLocal,
    ...filter,
    ...evaluation
  })
  const extraResults = useWorktreeJumpPaletteExtraResults({
    ...localState,
    ...filter,
    ...evaluation,
    visible,
    scoped
  })
  const openTabs = useWorktreeJumpPaletteOpenTabs({
    ...storeState,
    ...othersLocal,
    ...filter,
    ...worktrees,
    ...extraResults,
    ...evaluation
  })
  const recentTabs = useWorktreeJumpPaletteRecentTabs({
    ...storeState,
    ...othersLocal,
    ...filter,
    ...worktrees,
    ...openTabs
  })
  const projectTargets = useWorktreeJumpPaletteProjectTargets({
    ...storeState,
    ...othersLocal,
    ...filter,
    ...worktrees
  })
  const quickActions = useWorktreeJumpPaletteQuickActions({
    ...storeState,
    ...othersLocal,
    ...worktrees,
    ...openTabs,
    ...projectTargets
  })
  const chatHistory = useWorktreeJumpPaletteChatHistory({
    ...storeState,
    ...localState,
    ...filter,
    ...worktrees,
    ...extraResults,
    ...openTabs,
    scoped
  })
  const sections = useWorktreeJumpPaletteSections({
    ...localState,
    ...filter,
    ...worktrees,
    ...openTabs,
    ...recentTabs,
    ...projectTargets,
    ...quickActions,
    ...extraResults,
    ...chatHistory,
    ...taskUrl,
    scoped
  })
  const botScopeEntries = useWorktreeJumpPaletteBotScopeEntries({
    ...extraResults,
    scoped,
    query: localState.query,
    visibleExtraSections: sections.paletteSections.visibleExtraSections,
    handleExpandSection: sections.handleExpandSection
  })
  const listEntries = useWorktreeJumpPaletteListEntries({
    ...localState,
    ...botScopeEntries,
    ...worktrees,
    ...openTabs,
    ...sections,
    ...taskSearch,
    ...taskUrl
  })
  const selectionLifecycle = useWorktreeJumpPaletteSelectionLifecycle({
    ...storeState,
    ...localState,
    ...filter,
    ...worktrees,
    ...openTabs,
    ...recentTabs,
    ...projectTargets,
    ...quickActions,
    ...sections,
    ...listEntries,
    ...taskSearch,
    ...taskUrl
  })
  usePaintedChatHistory(
    chatHistory.chatHistory,
    sections.chatPlacement,
    visible && worktrees.hasQuery && storeState.resultsReady,
    !sections.chatPlacement.isAboveSections &&
      listEntries.listEntryRenderKeys.indexOf(selectionLifecycle.commandSelectedItemId) <
        listEntries.chatSlotEnd
  )
  const botScope = useWorktreeJumpPaletteBotScope({
    ...localState,
    visible,
    handleQueryChange: selectionLifecycle.handleQueryChange
  })
  const selectionActions = useWorktreeJumpPaletteSelectionActions({
    ...storeState,
    ...localState,
    ...quickActions,
    ...taskSearch,
    ...selectionLifecycle,
    botScope
  })
  const [pendingShortcodes] = useState(() => new PendingWorkspaceEmojiShortcodes())
  const emojiInput = useWorkspaceEmojiShortcodeInput({
    inputRef: localState.inputRef,
    onValueChange: selectionLifecycle.handleQueryChange,
    pendingShortcodes,
    value: localState.query
  })
  const handleOpenAutoFocus = useWorktreeJumpPaletteTypedQuery({
    inputRef: localState.inputRef,
    openSession: localState.openSession,
    botsEnabled: botScope.botsEnabled,
    enterBotScope: botScope.enterBotScope,
    handleValueChange: emojiInput.handleValueChange
  })
  const createAction = useWorktreeJumpPaletteCreateAction({
    pendingShortcodes,
    revealResultsNow,
    recentTabsReady: recentTabs.recentTabsReady,
    ...storeState,
    ...localState,
    ...filter,
    ...worktrees,
    ...quickActions,
    ...sections,
    ...selectionLifecycle,
    ...selectionActions,
    ...taskUrl
  })

  return {
    visible,
    resultsReady: storeState.resultsReady,
    paletteStatusInputsActive: storeState.paletteStatusInputsActive,
    activeWorktreeId: storeState.activeWorktreeId,
    activeWorkspaceExecutionHostId: storeState.activeWorkspaceExecutionHostId,
    lastVisitedAtByWorktreeId: storeState.lastVisitedAtByWorktreeId,
    settingsStatus: storeState.settingsStatus,
    waitingForSettings: storeState.waitingForSettings,
    settingsUnavailable: storeState.settingsUnavailable,
    ...pickPaletteViewFields({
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
    }),
    ...taskSearch,
    handleSelectItem: selectionActions.handleSelectItem,
    handleSelectTask: selectionActions.handleSelectTask,
    botScope,
    botScopeNote: botScopeEntries.botScopeNote,
    paletteNowMs: worktrees.hasQuery ? paletteSearchContext.nowMs : storeState.paletteNowMs,
    emojiInput,
    handleOpenAutoFocus,
    ...createAction
  }
}

export type WorktreeJumpPaletteController = ReturnType<typeof useWorktreeJumpPaletteController>
