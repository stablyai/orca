// A sign-in that would move this computer to another Orca account is refused while a bot's
// connectors belong to the current one. Say so, with the bots to move, instead of failing quietly.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** Shows why the account wasn't switched; `error` names the bots that hold it. */
export function showAccountSwitchRefusal(error: string): void {
  toast.error(
    translate(
      'auto.store.slices.orca.profiles.accountSwitchRefused',
      'Still signed in to your current account'
    ),
    { description: error }
  )
}
