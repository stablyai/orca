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
import { useTabReferenceHistoryPaletteSource } from '@/components/cmd-j/tab-reference-history-palette-source'
import { encodePaletteIdentity } from '../../../../shared/palette-match/palette-ranking'
import type { WorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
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
  const historyTerminalLookup = useMemo(
    () => ({
      tabsByWorktree: storeState.tabsByWorktree,
      terminalLayoutsByTabId: storeState.terminalLayoutsByTabId,
      agentStatusByPaneKey: storeState.agentStatusByPaneKey,
      agentConversationsByPaneKey: storeState.agentConversationsByPaneKey,
      sleepingAgentSessionsByPaneKey: storeState.sleepingAgentSessionsByPaneKey
    }),
    [
      storeState.agentConversationsByPaneKey,
      storeState.agentStatusByPaneKey,
      storeState.sleepingAgentSessionsByPaneKey,
      storeState.tabsByWorktree,
      storeState.terminalLayoutsByTabId
    ]
  )
  const tabReferenceHistorySource = useTabReferenceHistoryPaletteSource({
    query: othersLocal.paletteSearchQuery,
    visible,
    scoped,
    otherWindowOverview: openTabs.otherWindowOverview,
    unifiedTabsByWorktree: storeState.unifiedTabsByWorktree,
    terminalLookup: historyTerminalLookup
  })
  const combinedExtraResults = useMemo(() => {
    if (!tabReferenceHistorySource || tabReferenceHistorySource.results.length === 0) {
      return extraResults
    }
    return {
      ...extraResults,
      extraSections: [
        ...extraResults.extraSections,
        {
          source: tabReferenceHistorySource,
          items: tabReferenceHistorySource.results.map((result) => ({
            id: encodePaletteIdentity(['extra', tabReferenceHistorySource.id, result.id]),
            type: 'extra' as const,
            sourceId: tabReferenceHistorySource.id,
            result
          }))
        }
      ]
    }
  }, [extraResults, tabReferenceHistorySource])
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
  const sections = useWorktreeJumpPaletteSections({
    ...localState,
    ...filter,
    ...worktrees,
    ...openTabs,
    ...recentTabs,
    ...projectTargets,
    ...quickActions,
    ...combinedExtraResults,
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
    value: localState.query,
    disabled: localState.parsedTabReference !== null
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
    ...storeState,
    ...localState,
    ...taskUrl,
    ...taskSearch,
    ...filter,
    ...worktrees,
    ...openTabs,
    ...recentTabs,
    ...projectTargets,
    ...quickActions,
    ...combinedExtraResults,
    ...sections,
    ...listEntries,
    ...selectionLifecycle,
    ...selectionActions,
    botScope,
    botScopeNote: botScopeEntries.botScopeNote,
    paletteNowMs: worktrees.hasQuery ? paletteSearchContext.nowMs : storeState.paletteNowMs,
    emojiInput,
    handleOpenAutoFocus,
    ...createAction
  }
}

export type WorktreeJumpPaletteController = ReturnType<typeof useWorktreeJumpPaletteController>
