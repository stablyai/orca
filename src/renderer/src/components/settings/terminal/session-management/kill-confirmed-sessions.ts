import { toast } from 'sonner'
import type { PtyManagementSession } from '../../../../../../preload/api/terminal/pty-management-api'
import { translate } from '@/i18n/i18n'
import type { PendingSessionKill } from './ManageSessionKillDialog'

export function killConfirmedSessions(confirmed: PendingSessionKill): Promise<void> {
  return confirmed.scope === 'olderHosts'
    ? killOlderHostSessions(confirmed.sessions)
    : killOneSession(confirmed.session)
}

async function killOneSession(session: PtyManagementSession): Promise<void> {
  const { success } = await window.api.pty.management.killOne(session)
  if (success) {
    toast.success(
      translate('auto.components.settings.ManageSessionsSection.bfba05dccd', 'Killed session.')
    )
  } else {
    toast.error(
      translate(
        'auto.components.settings.ManageSessionsSection.0735b7a586',
        'Couldn’t kill session — it may already be gone.'
      )
    )
  }
}

async function killOlderHostSessions(sessions: PtyManagementSession[]): Promise<void> {
  const { remainingCount, listingIncomplete } =
    await window.api.pty.management.killOlderHostSessions({ sessions })
  if (remainingCount === 0 && !listingIncomplete) {
    toast.success(
      translate(
        'settings.terminal.manageSessions.olderHostsStopped',
        'Stopped all sessions on older hosts.'
      )
    )
  } else {
    toast.warning(
      translate(
        'settings.terminal.manageSessions.olderHostsRemaining',
        'Some sessions on older hosts may still be running.'
      )
    )
  }
}
