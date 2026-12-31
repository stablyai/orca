import type { MutableRefObject } from 'react'
import {
  AGENT_SETTINGS_TARGET_WAIT_MS,
  agentSettingsInventoryState,
  isAgentSettingsLayoutPending,
  isAgentSettingsRowId
} from '../agents/agent-settings-navigation'
import { requestSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import {
  watchForSettingsDeepLinkTarget,
  type SettingsDeepLinkTargetWatch
} from './settings-deep-link-target-watcher'
import {
  getSettingsScrollTarget,
  scheduleSettingsSubsectionScroll,
  scrollSubsectionIntoView
} from './settings-navigation-foundations'

export function isAgentsPaneDeepLinkTarget(
  scrollTargetId: string | null,
  pendingNavSectionId: string | null
): boolean {
  return (
    Boolean(scrollTargetId) &&
    (isAgentSettingsRowId(scrollTargetId!) ||
      (pendingNavSectionId === 'agents' && scrollTargetId !== pendingNavSectionId))
  )
}

export function watchAgentsSettingsDeepLinkTarget(args: {
  scrollTargetId: string
  container: HTMLElement | null
  contentScrollRef: MutableRefObject<HTMLElement | null>
  pendingNavSectionRef: MutableRefObject<string | null>
  pendingScrollTargetRef: MutableRefObject<string | null>
  pendingFocusTargetRef: MutableRefObject<string | null>
  pendingSubsectionScrollFrameRef: MutableRefObject<number | null>
  agentTargetDeadlineRef: MutableRefObject<{ id: string; expires: number } | null>
  setHighlightedSettingsTarget: (target: { id: string } | null) => void
  focusRevealedTarget: (targetId: string) => void
}): SettingsDeepLinkTargetWatch {
  const {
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
  } = args
  const isAgentRow = isAgentSettingsRowId(scrollTargetId)
  const root = container ?? document.body
  if (agentTargetDeadlineRef.current?.id !== scrollTargetId) {
    agentTargetDeadlineRef.current = {
      id: scrollTargetId,
      expires: Date.now() + AGENT_SETTINGS_TARGET_WAIT_MS
    }
  }
  const remaining = Math.max(0, agentTargetDeadlineRef.current.expires - Date.now())
  const dropTarget = (): void => {
    if (pendingScrollTargetRef.current === scrollTargetId) {
      pendingNavSectionRef.current = null
      pendingScrollTargetRef.current = null
      pendingFocusTargetRef.current = null
      agentTargetDeadlineRef.current = null
    }
  }
  const revealAndScroll = (): void => {
    if (pendingScrollTargetRef.current !== scrollTargetId) {
      return
    }
    const revealTarget = getSettingsScrollTarget(scrollTargetId, container)
    const wasHidden = Boolean(revealTarget?.closest('[hidden]'))
    if (revealTarget) {
      requestSettingsTargetReveal(revealTarget)
    }
    setHighlightedSettingsTarget({ id: scrollTargetId })
    if (isAgentRow && !wasHidden) {
      focusRevealedTarget(scrollTargetId)
      scrollSubsectionIntoView(scrollTargetId, container)
    } else {
      scheduleSettingsSubsectionScroll(pendingSubsectionScrollFrameRef, () => {
        focusRevealedTarget(scrollTargetId)
        scrollSubsectionIntoView(scrollTargetId, isAgentRow ? container : contentScrollRef.current)
      })
    }
    dropTarget()
  }
  return watchForSettingsDeepLinkTarget({
    root,
    timeoutMs: remaining,
    cancelOnUserInput: true,
    cancelOnWheel: true,
    waitForLayout: true,
    observeAttributes: true,
    isTargetPresent: () =>
      isAgentRow
        ? agentSettingsInventoryState(root) !== 'failed' &&
          getSettingsScrollTarget(scrollTargetId, container) !== null
        : !isAgentSettingsLayoutPending(root) &&
          getSettingsScrollTarget(scrollTargetId, container) !== null,
    isTargetUnavailable: isAgentRow
      ? () => agentSettingsInventoryState(root) !== 'pending'
      : undefined,
    onTargetPresent: revealAndScroll,
    onTimeout: () => {
      if (!isAgentRow && getSettingsScrollTarget(scrollTargetId, container) !== null) {
        revealAndScroll()
        return
      }
      dropTarget()
    },
    onCancel: dropTarget
  })
}
