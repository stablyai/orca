import {
  isAgentsPaneDeepLinkTarget,
  watchAgentsSettingsDeepLinkTarget
} from './watch-agents-settings-target'
import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { useEffect, useRef } from 'react'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import type { SettingsInteractionController } from '../page/use-settings-interaction-controller'
import type { SettingsNavigationModel } from './use-settings-navigation-model'
import { watchForSettingsDeepLinkTarget } from './settings-deep-link-target-watcher'
import { requestSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import {
  cancelMatchingSettingsTargetFocusHold,
  startRevealedSettingsTargetFocus
} from './settings-target-focus'
import {
  cancelPendingSettingsDeepLinkTargetWatch,
  getFallbackVisibleSection,
  getSettingsScrollTarget,
  scheduleSettingsSubsectionScroll,
  scrollSubsectionIntoView
} from './settings-navigation-foundations'

/** Activates, reveals and scrolls to the pending navigation target; outcomes belong to its generation. */
export function useSettingsPendingTargetEffect(
  model: SettingsStoreModel,
  interactions: SettingsInteractionController,
  navigation: SettingsNavigationModel
): void {
  const {
    activeSectionId,
    generalSubPage,
    setGeneralSubPage,
    setHighlightedSettingsTarget,
    pendingNavRequestTick,
    setActiveSectionId,
    setPendingNavRequestTick,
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
    pendingGenRef,
    notifyDestinationProgress
  } = interactions
  const { visibleNavSections, visibleSectionIds } = navigation

  const agentTargetDeadlineRef = useRef<{ id: string; expires: number } | null>(null)
  useEffect(() => {
    const scrollTargetId = pendingScrollTargetRef.current
    const pendingNavSectionId = pendingNavSectionRef.current
    const waitsForAgentsLayout = isAgentsPaneDeepLinkTarget(scrollTargetId, pendingNavSectionId)
    if (!waitsForAgentsLayout) {
      agentTargetDeadlineRef.current = null
    }
    // This pass re-evaluates the pending target; cancel the previous watch first.
    cancelPendingSettingsDeepLinkTargetWatch(pendingScrollTargetWatchRef)
    // Outcomes belong to the navigation that wrote the pending refs, captured before any synchronous check.
    const gen = pendingGenRef.current
    const settle = (outcome: 'present' | 'failed'): void => {
      if (gen === null || pendingGenRef.current !== gen) {
        return
      }
      if (outcome === 'failed') {
        cancelMatchingSettingsTargetFocusHold({ pendingFocusTargetRef, pendingFocusWatchRef }, gen)
      }
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      pendingFocusTargetRef.current = null
      pendingGenRef.current = null
      notifyDestinationProgress()
    }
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
        notifyDestinationProgress()
        return
      }
      cancelSettingsListReveal()
      const container = contentScrollRef.current
      if (container) {
        container.scrollTo({ top: 0 })
      }
      if (scrollTargetId !== pendingNavSectionId) {
        if (waitsForAgentsLayout) {
          pendingScrollTargetWatchRef.current = watchAgentsSettingsDeepLinkTarget({
            scrollTargetId,
            container,
            contentScrollRef,
            pendingScrollTargetRef,
            pendingSubsectionScrollFrameRef,
            agentTargetDeadlineRef,
            setHighlightedSettingsTarget,
            focusRevealedTarget,
            dropTarget: (outcome) => {
              if (gen !== null && pendingGenRef.current === gen) {
                agentTargetDeadlineRef.current = null
              }
              settle(outcome)
            }
          })
          notifyDestinationProgress()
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
            onTimeout: () => settle('failed')
          })
          notifyDestinationProgress()
          return
        }
        const revealTarget = getSettingsScrollTarget(scrollTargetId, container)
        if (revealTarget) {
          requestSettingsTargetReveal(revealTarget)
        }
        setHighlightedSettingsTarget({ id: scrollTargetId })
        focusRevealedTarget(scrollTargetId)
        scheduleSettingsSubsectionScroll(pendingSubsectionScrollFrameRef, () =>
          scrollSubsectionIntoView(scrollTargetId, contentScrollRef.current)
        )
      }
      setActiveSectionId(pendingNavSectionId)
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      pendingGenRef.current = null
      notifyDestinationProgress()
      return
    }

    if (!visibleSectionIds.has(activeSectionId) && visibleNavSections.length > 0) {
      setActiveSectionId(getFallbackVisibleSection(visibleNavSections)?.id ?? activeSectionId)
    }
  }, [
    activeSectionId,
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
    pendingGenRef,
    notifyDestinationProgress,
    setActiveSectionId,
    setPendingNavRequestTick,
    setSettingsSearchQuery,
    settingsSearchQuery,
    visibleSectionIds,
    visibleNavSections
  ])
}
