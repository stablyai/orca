import { Presence } from '../../components/motion/AutoHeight'
import { HostRouteNoticeBanner } from '../../components/host-connection/HostRouteNoticeBanner'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatWorkerAutoCloseCountdown } from '../../../../src/shared/orchestration/workers/worker-auto-close'
import { useMobileWorkerAutoClose, workerSubjectOf } from './mobile-worker-auto-close'
import type { MobileSessionController } from '../use-mobile-session-controller'

/** Above a temporary orchestration worker's terminal or chat: when it closes, and Keep open. */
export function MobileWorkerAutoCloseStrip({
  controller
}: {
  controller: MobileSessionController
}) {
  const t = useMobileTranslation()
  const { client, connState, sessionTabs, activeSessionTabId } = controller
  const tab = sessionTabs.find((entry) => entry.id === activeSessionTabId)
  const subject = workerSubjectOf(tab)
  const { state, nowMs, keepOpen } = useMobileWorkerAutoClose(
    client,
    connState,
    subject,
    tab?.type === 'agent-session' && tab.chatStatus?.structuredHostOwned === true
  )
  const chat = tab?.type === 'agent-session'
  const message =
    !state || state.kept
      ? null
      : state.closesAt === null
        ? chat
          ? t('session.workerAutoClose.chatRunning', 'Agent stops 2 min after it finishes')
          : t('session.workerAutoClose.running', 'Closes 2 min after it finishes')
        : chat
          ? t('session.workerAutoClose.chatFinished', 'Agent stops in {{countdown}}', {
              countdown: formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
            })
          : t('session.workerAutoClose.finished', 'Closes in {{countdown}}', {
              countdown: formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
            })
  // Fades without easing its height: the terminal under it refits on every resize.
  return (
    <Presence animateHeight={false}>
      {message !== null && (
        <HostRouteNoticeBanner
          message={message}
          action={{ label: t('session.workerAutoClose.keepOpen', 'Keep open'), onPress: keepOpen }}
        />
      )}
    </Presence>
  )
}
