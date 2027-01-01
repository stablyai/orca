import { useCallback, useMemo } from 'react'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { bestCmdJPaletteSectionQualityClass } from '@/components/cmd-j/palette-results'
import {
  bestPaletteDestination,
  bestPaletteQualityRank,
  shouldExtraSectionLeadPaletteSections,
  shouldIntentSectionLeadPaletteSections,
  shouldOpenTabsLeadPaletteSections
} from '@/lib/workspace/search/palette/cmd-j-section-leadership'
import {
  capPaletteSection,
  layoutMultiPrimaryPaletteSections,
  PALETTE_SECTION_EXPAND_STEP,
  PALETTE_SECTION_RENDER_CAP,
  TYPED_QUERY_LEADING_PREVIEW
} from '@/components/cmd-j/palette-section-render-cap'
import {
  DIGIT_INDEX_ACTION_ID,
  DIGIT_INDEX_ADDRESSABLE_ROWS,
  EMPTY_QUERY_RECENT_TAB_CAP,
  EMPTY_QUERY_ROW_BUDGET,
  EMPTY_QUERY_WORKTREE_CAP,
  type OpenTabPaletteItem,
  type PaletteItem,
  type WorktreePaletteItem
} from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteOpenTabs } from '../tabs/use-worktree-jump-palette-open-tabs'
import type { WorktreeJumpPaletteProjectTargets } from '../workspaces/use-worktree-jump-palette-project-targets'
import type { WorktreeJumpPaletteQuickActions } from '../workspaces/use-worktree-jump-palette-quick-actions'
import type { WorktreeJumpPaletteRecentTabs } from '../tabs/use-worktree-jump-palette-recent-tabs'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'
import type { VisiblePaletteExtraSection } from './worktree-jump-palette-extra-list-entries'
import type { WorktreeJumpPaletteExtraResults } from './use-worktree-jump-palette-extra-results'
import { placeChatHistory, type ChatHistoryResults } from './palette-chat-history-placement'

type WorktreeJumpPaletteSectionsInput = WorktreeJumpPaletteOpenTabs &
  WorktreeJumpPaletteRecentTabs &
  WorktreeJumpPaletteProjectTargets &
  Pick<WorktreeJumpPaletteQuickActions, 'middleItems'> &
  Pick<WorktreeJumpPaletteWorktrees, 'hasQuery'> &
  Pick<WorktreeJumpPaletteExtraResults, 'extraSections'> & {
    scoped: boolean
    chatHistory: ChatHistoryResults
  } & Pick<
    WorktreeJumpPaletteLocalState,
    | 'createWorktreeName'
    | 'showCreateAction'
    | 'expandedSectionCaps'
    | 'setExpandedSectionCaps'
    | 'selectedItemId'
  >

export function useWorktreeJumpPaletteSections({
  scoped,
  hasQuery,
  worktreeItems,
  openTabItems,
  recentTabItems,
  recentTabsReady,
  projectTargetItems,
  middleItems,
  extraSections,
  chatHistory,
  createWorktreeName,
  showCreateAction,
  expandedSectionCaps,
  setExpandedSectionCaps,
  selectedItemId
}: WorktreeJumpPaletteSectionsInput) {
  const openTabsMatchBetter = useMemo(() => {
    if (!hasQuery) {
      return true
    }
    return shouldOpenTabsLeadPaletteSections({
      bestWorktreeQualityRank: bestPaletteQualityRank(
        worktreeItems.map((item) => item.match.qualityClass)
      ),
      bestOpenTabQualityRank: bestPaletteQualityRank(
        openTabItems.map((item) => item.result.qualityClass)
      ),
      bestWorktreeDestination: bestPaletteDestination(worktreeItems.map((item) => item.match.rank)),
      bestOpenTabDestination: bestPaletteDestination(openTabItems.map((item) => item.result.rank))
    })
  }, [hasQuery, openTabItems, worktreeItems])

  const bestWorkspaceOrTabQualityRank = useMemo(
    () =>
      Math.min(
        bestPaletteQualityRank(worktreeItems.map((item) => item.match.qualityClass)),
        bestPaletteQualityRank(openTabItems.map((item) => item.result.qualityClass))
      ),
    [openTabItems, worktreeItems]
  )

  const extraSectionLeads = useCallback(
    ({ source, items }: (typeof extraSections)[number]) =>
      hasQuery &&
      shouldExtraSectionLeadPaletteSections({
        bestEntityQualityRank: bestWorkspaceOrTabQualityRank,
        bestExtraQualityRank: bestPaletteQualityRank(items.map((item) => item.result.qualityClass)),
        leadsOnTie: source.leadsOnTie
      }),
    [bestWorkspaceOrTabQualityRank, hasQuery]
  )
  const hasSectionBelowChats =
    openTabsMatchBetter &&
    (worktreeItems.length > 0 ||
      extraSections.some(
        (section) =>
          section.source.typedPlacement === 'before-workspaces' &&
          section.items.length > 0 &&
          !extraSectionLeads(section)
      ))
  const liveSections = Number(worktreeItems.length > 0) + Number(openTabItems.length > 0)
  const hasOtherMatches =
    extraSections.length > 0 || middleItems.length > 0 || projectTargetItems.length > 0
  const chatPlacement = useMemo(
    () =>
      placeChatHistory(chatHistory, {
        sections: liveSections,
        hasOtherMatches,
        bestQualityRank: bestWorkspaceOrTabQualityRank,
        hasSectionBelow: hasSectionBelowChats
      }),
    [
      bestWorkspaceOrTabQualityRank,
      chatHistory,
      hasOtherMatches,
      hasSectionBelowChats,
      liveSections
    ]
  )
  // Open Tabs and Chat history stay neighbors, also when chats lead the list.
  const openTabsLeadSections =
    openTabsMatchBetter || (chatPlacement.slot.leads && openTabItems.length > 0)

  const middleLeadsSections = useMemo(() => {
    if (!hasQuery) {
      return false
    }
    const bestEntityQualityRank = Math.min(
      bestWorkspaceOrTabQualityRank,
      chatPlacement.qualityRank,
      bestPaletteQualityRank(
        extraSections.flatMap((section) => section.items.map((item) => item.result.qualityClass))
      )
    )
    return shouldIntentSectionLeadPaletteSections({
      bestEntityQualityRank,
      bestIntentQualityRank: bestPaletteQualityRank([
        bestCmdJPaletteSectionQualityClass(middleItems.map((item) => item.result)),
        bestCmdJPaletteSectionQualityClass(projectTargetItems.map((item) => item.result))
      ])
    })
  }, [
    bestWorkspaceOrTabQualityRank,
    chatPlacement,
    extraSections,
    hasQuery,
    middleItems,
    projectTargetItems
  ])

  const handleExpandSection = useCallback(
    (sectionKey: string) => {
      setExpandedSectionCaps((previous) => ({
        ...previous,
        [sectionKey]: (previous[sectionKey] ?? 0) + PALETTE_SECTION_EXPAND_STEP
      }))
    },
    [setExpandedSectionCaps]
  )

  const openTabsCap = PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps['open-tabs'] ?? 0)
  const middleCap = PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps.middle ?? 0)
  const middleIndexById = useMemo(
    () => new Map(middleItems.map((item, index) => [item.id, index])),
    [middleItems]
  )
  const tabs = hasQuery ? openTabItems : recentTabItems
  const tabCap =
    hasQuery || expandedSectionCaps['open-tabs'] ? openTabsCap : EMPTY_QUERY_RECENT_TAB_CAP
  const openTabIndexById = useMemo(
    () => new Map(tabs.map((item, index) => [item.id, index])),
    [tabs]
  )
  const worktreeIndexById = useMemo(
    () => new Map(worktreeItems.map((item, index) => [item.id, index])),
    [worktreeItems]
  )
  const retainedMiddleId =
    hasQuery && (middleIndexById.get(selectedItemId) ?? -1) >= middleCap ? selectedItemId : null
  const retainedOpenTabId =
    (openTabIndexById.get(selectedItemId) ?? -1) >= tabCap ? selectedItemId : null
  const visibleTabCount = Math.min(tabs.length, tabCap)
  const baseWorktreeCap = hasQuery
    ? PALETTE_SECTION_RENDER_CAP
    : Math.min(
        visibleTabCount === 0 ? EMPTY_QUERY_ROW_BUDGET : EMPTY_QUERY_WORKTREE_CAP,
        Math.max(1, EMPTY_QUERY_ROW_BUDGET - visibleTabCount)
      )
  const worktreeCap = baseWorktreeCap + (expandedSectionCaps.worktrees ?? 0)
  const retainedWorktreeId =
    (worktreeIndexById.get(selectedItemId) ?? -1) >= worktreeCap ? selectedItemId : null

  const paletteSections = useMemo(() => {
    const retainOpenTab = (item: { id: string }): boolean => item.id === retainedOpenTabId
    const retainWorktree = retainedWorktreeId
      ? (item: { id: string }): boolean => item.id === retainedWorktreeId
      : undefined
    const openTabs = capPaletteSection<PaletteItem>(tabs, tabCap, retainOpenTab)
    const worktrees = capPaletteSection(worktreeItems, worktreeCap, retainWorktree)
    const projectTargets = capPaletteSection(
      hasQuery ? projectTargetItems : [],
      PALETTE_SECTION_RENDER_CAP + (expandedSectionCaps.projects ?? 0)
    )
    const middle = capPaletteSection(
      hasQuery ? middleItems : [],
      middleCap,
      (item) => item.id === retainedMiddleId
    )
    const multiPrimaryFirstScreen =
      hasQuery && openTabs.visible.length > 0 && worktrees.visible.length > 0
    const { slot: chats, leadingPreview } = chatPlacement
    const splitsLiveRows =
      multiPrimaryFirstScreen || (hasQuery && !chats.leads && chats.visible.length > 0)
    const multiPrimaryLayout = splitsLiveRows
      ? layoutMultiPrimaryPaletteSections<WorktreePaletteItem | OpenTabPaletteItem>({
          leadingItems: openTabsLeadSections ? openTabItems : worktreeItems,
          trailingItems: openTabsLeadSections ? worktreeItems : openTabItems,
          leadingPreviewCount:
            leadingPreview +
            (expandedSectionCaps[openTabsLeadSections ? 'open-tabs' : 'worktrees'] ?? 0),
          leadingHardCap: openTabsLeadSections ? openTabsCap : worktreeCap,
          trailingHardCap: openTabsLeadSections ? worktreeCap : openTabsCap,
          leadingRetain: openTabsLeadSections ? retainOpenTab : retainWorktree,
          trailingRetain: openTabsLeadSections ? retainWorktree : retainOpenTab,
          // Both sections first drawn without chats keep their counts, so late chats move nothing.
          showsLoneRow: !multiPrimaryFirstScreen || leadingPreview < TYPED_QUERY_LEADING_PREVIEW
        })
      : null
    return {
      // Whole-field equality outranks website navigation; exact words alone do not.
      hasExactEntityDestination:
        worktreeItems.some((item) => (item.match.rank?.destination ?? 3) <= 1) ||
        openTabItems.some((item) => (item.result.rank?.destination ?? 3) <= 1) ||
        extraSections.some((section) =>
          section.items.some((item) => (item.result.rank?.destination ?? 3) <= 1)
        ) ||
        chatPlacement.hasExactName,
      visibleWorktreeItems: worktrees.visible as PaletteItem[],
      worktreeOverflowCount: worktrees.overflowCount,
      visibleProjectTargetItems: projectTargets.visible as PaletteItem[],
      projectTargetOverflowCount: projectTargets.overflowCount,
      visibleMiddleItems: middle.visible as PaletteItem[],
      middleOverflowCount: middle.overflowCount,
      visibleOpenTabItems: openTabs.visible as PaletteItem[],
      openTabOverflowCount: openTabs.overflowCount,
      multiPrimaryFirstScreen,
      multiPrimaryLayout,
      visibleExtraSections: extraSections.map((section): VisiblePaletteExtraSection => {
        const { source, items } = section
        const expanded = expandedSectionCaps[`extra:${source.id}`] ?? 0
        const capped = capPaletteSection(
          items,
          // Showing only bots lists all of them, up to the usual render cap.
          (hasQuery || scoped ? PALETTE_SECTION_RENDER_CAP : source.emptyQueryCap) + expanded
        )
        return {
          source,
          visible: capped.visible,
          overflowCount: capped.overflowCount,
          leads: extraSectionLeads(section)
        }
      })
    }
  }, [
    chatPlacement,
    expandedSectionCaps,
    extraSectionLeads,
    extraSections,
    hasQuery,
    middleCap,
    middleItems,
    openTabItems,
    openTabsLeadSections,
    openTabsCap,
    projectTargetItems,
    tabs,
    tabCap,
    scoped,
    retainedMiddleId,
    retainedOpenTabId,
    retainedWorktreeId,
    worktreeCap,
    worktreeItems
  ])

  const { recentTabShortcutIndexByItem, recentTabShortcutIndexById } = useMemo(() => {
    const rows = recentTabsReady
      ? paletteSections.visibleOpenTabItems.slice(0, DIGIT_INDEX_ADDRESSABLE_ROWS)
      : []
    return {
      recentTabShortcutIndexByItem: new Map(rows.map((item, index) => [item, index])),
      recentTabShortcutIndexById: new Map(rows.map((item, index) => [item.id, index]))
    }
  }, [paletteSections, recentTabsReady])
  const digitShortcutModifiers =
    useShortcutKeyComboDetails(DIGIT_INDEX_ACTION_ID)[0]?.keys.slice(0, -1) ?? []

  return {
    openTabsLeadSections,
    middleLeadsSections,
    paletteSections,
    chatPlacement,
    recentTabShortcutIndexByItem,
    recentTabShortcutIndexById,
    digitShortcutModifiers,
    createWorktreeName,
    showCreateAction,
    handleExpandSection
  }
}

export type WorktreeJumpPaletteSections = ReturnType<typeof useWorktreeJumpPaletteSections>
