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
  pendingScrollTargetRef: MutableRefObject<string | null>
  pendingSubsectionScrollFrameRef: MutableRefObject<number | null>
  agentTargetDeadlineRef: MutableRefObject<{ id: string; expires: number } | null>
  setHighlightedSettingsTarget: (target: { id: string } | null) => void
  focusRevealedTarget: (targetId: string) => void
  /** Clears the pending target; the caller decides whether this navigation still owns it. */
  dropTarget: (outcome: 'present' | 'failed') => void
}): SettingsDeepLinkTargetWatch {
  const {
    scrollTargetId,
    container,
    contentScrollRef,
    pendingScrollTargetRef,
    pendingSubsectionScrollFrameRef,
    agentTargetDeadlineRef,
    setHighlightedSettingsTarget,
    focusRevealedTarget,
    dropTarget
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
  const revealAndScroll = (): void => {
    if (pendingScrollTargetRef.current !== scrollTargetId) {
      return
    }
    const revealTarget = getSettingsScrollTarget(scrollTargetId, container)
    if (revealTarget && !isAgentRow) {
      requestSettingsTargetReveal(revealTarget)
    }
    setHighlightedSettingsTarget({ id: scrollTargetId })
    focusRevealedTarget(scrollTargetId)
    if (isAgentRow) {
      scrollSubsectionIntoView(scrollTargetId, container)
    } else {
      scheduleSettingsSubsectionScroll(pendingSubsectionScrollFrameRef, () =>
        scrollSubsectionIntoView(scrollTargetId, contentScrollRef.current)
      )
    }
    dropTarget('present')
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
      dropTarget('failed')
    },
    onCancel: () => dropTarget('failed')
  })
}
