import {
  isAgentsPaneDeepLinkTarget,
  watchAgentsSettingsDeepLinkTarget
} from './watch-agents-settings-target'
import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { useEffect, useRef } from 'react'
import { useSettingsRepoHooksInspection } from './use-settings-repo-hooks-inspection'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import type { SettingsInteractionController } from '../page/use-settings-interaction-controller'
import type { SettingsNavigationModel } from './use-settings-navigation-model'
import type { SettingsTerminalModel } from '../page/use-settings-terminal-model'
import { watchForSettingsDeepLinkTarget } from './settings-deep-link-target-watcher'
import { requestSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import { startRevealedSettingsTargetFocus } from './settings-target-focus'
import {
  cancelPendingSettingsDeepLinkTargetWatch,
  getFallbackVisibleSection,
  getSettingsScrollTarget,
  scheduleSettingsSubsectionScroll,
  scrollSubsectionIntoView
} from './settings-navigation-foundations'

export function useSettingsRepoScrollEffects(
  model: SettingsStoreModel,
  interactions: SettingsInteractionController,
  navigation: SettingsNavigationModel,
  terminal: SettingsTerminalModel
): void {
  const {
    activeSectionId,
    generalSubPage,
    setGeneralSubPage,
    setHighlightedSettingsTarget,
    pendingNavRequestTick,
    repos,
    setActiveSectionId,
    setPendingNavRequestTick,
    setRepoHooksMap,
    setSettingsSearchQuery,
    settingsSearchQuery
  } = model
  const {
    contentScrollRef,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef,
    pendingSubsectionScrollFrameRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    repoHooksRequestSeqRef
  } = interactions
  const { activePageSectionIds, visibleNavSections, visibleSectionIds } = navigation
  const { neededRepos } = terminal

  useSettingsRepoHooksInspection({
    repos,
    neededRepos,
    repoHooksRequestSeqRef,
    setRepoHooksMap
  })

  const showingMcpDetail = activeSectionId === 'mcp-servers' && model.mcpServerSubPage != null
  const previouslyShowingMcpDetail = useRef(false)
  const agentTargetDeadlineRef = useRef<{ id: string; expires: number } | null>(null)
  useEffect(() => {
    // Back, deletion and a host change can all return to the list below Share Skills.
    if (
      previouslyShowingMcpDetail.current &&
      !showingMcpDetail &&
      activeSectionId === 'mcp-servers' &&
      visibleSectionIds.has(activeSectionId) &&
      !pendingNavSectionRef.current
    ) {
      pendingNavSectionRef.current = activeSectionId
      pendingScrollTargetRef.current = activeSectionId
    }
    previouslyShowingMcpDetail.current = showingMcpDetail
    const scrollTargetId = pendingScrollTargetRef.current
    const pendingNavSectionId = pendingNavSectionRef.current
    const waitsForAgentsLayout = isAgentsPaneDeepLinkTarget(scrollTargetId, pendingNavSectionId)
    if (!waitsForAgentsLayout) {
      agentTargetDeadlineRef.current = null
    }
    // This pass re-evaluates the pending target; cancel the previous watch first.
    cancelPendingSettingsDeepLinkTargetWatch(pendingScrollTargetWatchRef)
    const focusRevealedTarget = (targetId: string): void =>
      startRevealedSettingsTargetFocus(
        { pendingFocusTargetRef, pendingFocusWatchRef },
        contentScrollRef.current,
        targetId
      )

    // Subsection links clear filters that could hide their rows; pane links retain filtering to force the pane open.
    if (
      scrollTargetId &&
      pendingNavSectionId &&
      scrollTargetId !== pendingNavSectionId &&
      settingsSearchQuery.trim() !== ''
    ) {
      setSettingsSearchQuery('')
      return
    }

    if (scrollTargetId && pendingNavSectionId && visibleSectionIds.has(pendingNavSectionId)) {
      // Inactive panes have no DOM; activate before locating the subsection next render.
      const requestedGeneralSubPage = resolveGeneralSubPage(scrollTargetId)
      if (
        activeSectionId !== pendingNavSectionId ||
        (pendingNavSectionId === 'general' && generalSubPage !== requestedGeneralSubPage)
      ) {
        if (pendingNavSectionId === 'general') {
          setGeneralSubPage(requestedGeneralSubPage)
        }
        setActiveSectionId(pendingNavSectionId)
        return
      }
      cancelSettingsListReveal()
      const container = contentScrollRef.current
      if (container) {
        container.scrollTo({ top: 0 })
      }
      const isSubsection = scrollTargetId !== pendingNavSectionId
      if (isSubsection || activePageSectionIds.indexOf(pendingNavSectionId) > 0) {
        if (waitsForAgentsLayout) {
          pendingScrollTargetWatchRef.current = watchAgentsSettingsDeepLinkTarget({
            scrollTargetId,
            container,
            contentScrollRef,
            pendingNavSectionRef,
            pendingScrollTargetRef,
            pendingFocusTargetRef,
            pendingSubsectionScrollFrameRef,
            agentTargetDeadlineRef,
            setHighlightedSettingsTarget,
            focusRevealedTarget
          })
          return
        }
        // Retain pending refs until the lazy subsection mounts.
        if (!getSettingsScrollTarget(scrollTargetId, container)) {
          // Async rows may mount without another effect pass; observe their arrival.
          pendingScrollTargetWatchRef.current = watchForSettingsDeepLinkTarget({
            root: container,
            isTargetPresent: () =>
              getSettingsScrollTarget(scrollTargetId, contentScrollRef.current) !== null,
            onTargetPresent: () => setPendingNavRequestTick((tick) => tick + 1),
            onTimeout: () => {
              pendingNavSectionRef.current = null
              pendingScrollTargetRef.current = null
              pendingFocusTargetRef.current = null
            }
          })
          return
        }
        if (isSubsection) {
          const revealTarget = getSettingsScrollTarget(scrollTargetId, container)
          if (revealTarget) {
            requestSettingsTargetReveal(revealTarget)
          }
          setHighlightedSettingsTarget({ id: scrollTargetId })
          focusRevealedTarget(scrollTargetId)
        }
        scheduleSettingsSubsectionScroll(pendingSubsectionScrollFrameRef, () =>
          scrollSubsectionIntoView(scrollTargetId, contentScrollRef.current, 'if-needed')
        )
      }
      setActiveSectionId(pendingNavSectionId)
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      return
    }

    if (!visibleSectionIds.has(activeSectionId) && visibleNavSections.length > 0) {
      setActiveSectionId(getFallbackVisibleSection(visibleNavSections)?.id ?? activeSectionId)
    }
  }, [
    activePageSectionIds,
    activeSectionId,
    showingMcpDetail,
    generalSubPage,
    setGeneralSubPage,
    setHighlightedSettingsTarget,
    contentScrollRef,
    pendingNavRequestTick,
    pendingNavSectionRef,
    pendingScrollTargetRef,
    pendingScrollTargetWatchRef,
    pendingSubsectionScrollFrameRef,
    pendingFocusTargetRef,
    pendingFocusWatchRef,
    setActiveSectionId,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery,
    visibleSectionIds,
    visibleNavSections
  ])
}
