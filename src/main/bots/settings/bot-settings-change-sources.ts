import { onGoogleSetupRunChanged } from '../../google/google-setup-change-events'
import { onBotToolSignInChanged } from '../tools/bot-tool-sign-in-changed'
import { onBotToolCredentialEnded } from '../tools/bot-tool-credential-ended'

/** What a bot's settings rows show that changes outside its settings: setup cards re-read the bot's
 *  Google setup run, and tool rows re-read on a sign-in or a credential that ends (a tool removed, a
 *  sign-in replaced). Returns the stops. */
export function watchBotSettingsChangeSources(changed: (botId?: string) => void): (() => void)[] {
  return [
    onGoogleSetupRunChanged((botId) => changed(botId)),
    onBotToolSignInChanged(() => changed()),
    onBotToolCredentialEnded(() => changed())
  ]
}
