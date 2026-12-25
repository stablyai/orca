import type { MobileSessionGroups } from '../mobile-session-groups'
import { memo } from 'react'
import { Presence } from '../../components/motion/AutoHeight'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatWorkerAutoCloseCountdown } from '../../../../src/shared/orchestration/workers/worker-auto-close'
import { useMobileWorkerAutoClose, workerSubjectOf } from './mobile-worker-auto-close'

export type MobileWorkerAutoCloseStripController = Pick<
  MobileSessionGroups,
  'connection' | 'tabState'
>

/** Above a temporary orchestration worker's terminal or chat: when it closes, and Keep open. */
export const MobileWorkerAutoCloseStrip = memo(function MobileWorkerAutoCloseStrip({
  controller
}: {
  controller: MobileWorkerAutoCloseStripController
}) {
  const t = useMobileTranslation()
  const { client, connState } = controller.connection
  const { sessionTabs, activeSessionTabId } = controller.tabState
  const subject = workerSubjectOf(sessionTabs.find((tab) => tab.id === activeSessionTabId))
  const { state, nowMs, keepOpen } = useMobileWorkerAutoClose(client, connState, subject)
  // Only once the countdown runs: while the worker works, the rule it states doesn't matter yet.
  const activeState = state && !state.kept && state.closesAt !== null ? state : null
  const message =
    activeState === null || activeState.closesAt === null
      ? null
      : t('session.workerAutoClose.finished', 'Closes in {{countdown}}', {
          countdown: formatWorkerAutoCloseCountdown(activeState.closesAt, nowMs)
        })
  // Only unbound workers get the Worker badge; a bound child terminal is not itself a worker.
  const badge =
    activeState && !activeState.boundTo ? t('session.workerAutoClose.badge', 'Worker') : undefined
  const badgeAccessibilityLabel = badge
    ? t('session.workerAutoClose.badgeTooltip', 'Orchestration worker')
    : undefined
  // Fades without easing its height: the terminal under it refits on every resize.
  return (
    <Presence animateHeight={false}>
      {message !== null && (
        <HostRouteNoticeBanner
          badge={badge}
          badgeAccessibilityLabel={badgeAccessibilityLabel}
          message={message}
          action={{ label: t('session.workerAutoClose.keepOpen', 'Keep open'), onPress: keepOpen }}
        />
      )}
    </Presence>
  )
})
