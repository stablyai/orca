import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { KillAllTerminalSurfacesSummary } from './kill-all-terminal-surfaces'

export function showKillAllTerminalSurfacesResult(summary: KillAllTerminalSurfacesSummary): void {
  const surfaceDescription =
    summary.targetCount > 0
      ? translate(
          'auto.components.shared.useDaemonActions.71a8d342b0',
          'Terminal tabs absent: {{value0}}/{{value1}}. Failed close attempts: {{value2}}. Exact PTY shutdown requests accepted: {{value3}}; failed: {{value4}}.',
          {
            value0: summary.absentTargetCount,
            value1: summary.targetCount,
            value2: summary.failedCloseAttemptCount,
            value3: summary.exactKillAcceptedCount,
            value4: summary.exactKillRejectedCount
          }
        )
      : null
  const daemonDescription =
    summary.daemon.status === 'rejected'
      ? translate(
          'auto.components.shared.useDaemonActions.2e57c1a940',
          'The daemon shutdown result is unverified because its management request failed.'
        )
      : translate(
          'auto.components.shared.useDaemonActions.993af6052c',
          'Daemon management reported exited: {{value0}}/{{value1}}; still present before exact cleanup: {{value2}}.',
          {
            value0: summary.daemon.killedCount,
            value1: summary.daemon.killedCount + summary.daemon.remainingCount,
            value2: summary.daemon.remainingCount
          }
        )
  const inventoryWarning =
    summary.daemon.status === 'fulfilled' && summary.daemon.listingIncomplete
      ? translate(
          'components.shared.useDaemonActions.someSessionsUnchecked',
          'Some sessions couldn’t be checked.'
        )
      : null
  const description = [
    [surfaceDescription, daemonDescription].filter(Boolean).join(' '),
    inventoryWarning
  ]
    .filter(Boolean)
    .join('\n')
  const noticeOptions = inventoryWarning
    ? { description, classNames: { description: 'whitespace-pre-line' } }
    : { description }
  if (summary.daemon.status === 'rejected') {
    toast.error(
      translate(
        'auto.components.shared.useDaemonActions.1f0d8ac762',
        'Terminal cleanup finished with errors.'
      ),
      noticeOptions
    )
    return
  }
  if (summary.failedCloseAttemptCount > 0 || summary.exactKillRejectedCount > 0) {
    toast.error(
      translate(
        'auto.components.shared.useDaemonActions.1f0d8ac762',
        'Terminal cleanup finished with errors.'
      ),
      noticeOptions
    )
    return
  }
  if (summary.daemon.remainingCount > 0 || summary.daemon.listingIncomplete) {
    toast.warning(
      translate(
        'auto.components.shared.useDaemonActions.80b6ea14cf',
        'Terminal cleanup finished with warnings.'
      ),
      noticeOptions
    )
    return
  }
  if (summary.targetCount === 0 && summary.daemon.killedCount === 0) {
    toast.info(
      translate(
        'auto.components.shared.useDaemonActions.47cd2a50e9',
        'No sessions or terminal tabs were reported.'
      )
    )
    return
  }
  toast.success(
    summary.targetCount > 0
      ? translate(
          'auto.components.shared.useDaemonActions.c34fb1098d',
          'Terminal tabs closed and shutdown requested.'
        )
      : translate(
          'auto.components.shared.useDaemonActions.d9657ac204',
          'Terminal session shutdown requested.'
        ),
    noticeOptions
  )
}
