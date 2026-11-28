import {
  AGENT_SETTINGS_TARGET_WAIT_MS,
  agentSettingsInventoryState,
  isAgentSettingsRowId
} from '../agents/agent-settings-navigation'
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
  cancelPendingSettingsSubsectionScrollFrame,
  getFallbackVisibleSection,
  getSettingsScrollTarget,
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
    if (!scrollTargetId || !isAgentSettingsRowId(scrollTargetId)) {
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
        if (isAgentSettingsRowId(scrollTargetId)) {
          const root = container ?? document.body
          if (agentTargetDeadlineRef.current?.id !== scrollTargetId) {
            agentTargetDeadlineRef.current = {
              id: scrollTargetId,
              expires: Date.now() + AGENT_SETTINGS_TARGET_WAIT_MS
            }
          }
          const remaining = Math.max(0, agentTargetDeadlineRef.current.expires - Date.now())
          const dropTarget = (outcome: 'present' | 'failed'): void => {
            if (gen !== null && pendingGenRef.current === gen) {
              agentTargetDeadlineRef.current = null
            }
            settle(outcome)
          }
          pendingScrollTargetWatchRef.current = watchForSettingsDeepLinkTarget({
            root,
            timeoutMs: remaining,
            cancelOnInteraction: true,
            waitForLayout: true,
            isTargetPresent: () =>
              agentSettingsInventoryState(root) !== 'failed' &&
              getSettingsScrollTarget(scrollTargetId, container) !== null,
            isTargetUnavailable: () => agentSettingsInventoryState(root) !== 'pending',
            onTargetPresent: () => {
              if (pendingScrollTargetRef.current !== scrollTargetId) {
                return
              }
              scrollSubsectionIntoView(scrollTargetId, container)
              setHighlightedSettingsTarget({ id: scrollTargetId })
              focusRevealedTarget(scrollTargetId)
              dropTarget('present')
            },
            onTimeout: () => dropTarget('failed'),
            onCancel: () => dropTarget('failed')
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
        const scrollToSubsection = (): void => {
          scrollSubsectionIntoView(scrollTargetId, contentScrollRef.current)
        }
        scrollToSubsection()
        cancelPendingSettingsSubsectionScrollFrame(pendingSubsectionScrollFrameRef)
        let completed = false
        let frameId: number | undefined
        frameId = requestAnimationFrame(() => {
          completed = true
          if (pendingSubsectionScrollFrameRef.current === frameId) {
            pendingSubsectionScrollFrameRef.current = null
          }
          scrollToSubsection()
        })
        if (!completed) {
          pendingSubsectionScrollFrameRef.current = frameId
        }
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
