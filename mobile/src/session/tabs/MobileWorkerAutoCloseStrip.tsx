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
  const tab = sessionTabs.find((candidate) => candidate.id === activeSessionTabId)
  const subject = workerSubjectOf(tab)
  const chat = tab?.type === 'agent-session'
  const ownsProvider = chat ? tab.chatStatus?.structuredHostOwned === true : undefined
  const { state, nowMs, keepOpen } = useMobileWorkerAutoClose(
    client,
    connState,
    subject,
    ownsProvider
  )
  const stopped = state?.kept === false && state.stopped === true
  let message = null
  if (stopped && !ownsProvider) {
    message = t('session.workerAutoClose.chatStopped', 'Agent stopped')
  } else if (state?.kept === false && !stopped) {
    if (state.closesAt === null) {
      message = chat
        ? t('session.workerAutoClose.chatRunning', 'Agent stops 2 min after finishing')
        : t('session.workerAutoClose.running', 'Closes 2 min after it finishes')
    } else {
      const countdown = formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
      message = chat
        ? t('session.workerAutoClose.chatFinished', 'Agent stops in {{countdown}}', { countdown })
        : t('session.workerAutoClose.finished', 'Closes in {{countdown}}', { countdown })
    }
  }
  // Fades without easing its height: the terminal under it refits on every resize.
  return (
    <Presence animateHeight={false}>
      {message !== null && (
        <HostRouteNoticeBanner
          message={message}
          {...(!stopped
            ? {
                action: {
                  label: t('session.workerAutoClose.keepOpen', 'Keep open'),
                  onPress: keepOpen
                }
              }
            : {})}
        />
      )}
    </Presence>
  )
}
