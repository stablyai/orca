import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { focusTerminal } from './agent-session/open/open-located-agent-message-sender'

/** `orca://terminal/<handle>`: shows that terminal on this computer as `orca terminal switch` does. */
export function openTerminalLink(handle: string): Promise<void> {
  const missing = (): void => {
    toast.info(
      translate('bots.deepLink.terminalMissing', "That terminal isn't open on this computer.")
    )
  }
  return focusTerminal(handle, null, { gone: missing, lookupFailure: missing })
}
