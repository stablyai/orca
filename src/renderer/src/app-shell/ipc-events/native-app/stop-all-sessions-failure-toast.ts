import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export function showStopAllFailure(): void {
  toast.error(
    translate(
      'quitAndStopAllSessions.failed',
      "Couldn't stop every terminal session, so Orca stayed open."
    ),
    { id: 'stop-all-sessions-failed' }
  )
}
