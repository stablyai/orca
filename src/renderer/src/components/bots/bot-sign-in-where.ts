// Which computer a bot's agent isn't signed in on. A bot on Windows runs the Windows agent, so a
// sign-in made inside WSL doesn't count for it; naming the computer says where to sign in.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function botSignInWhereText(
  input: {
    agent: string
    /** The bot's computer by name; null when it is this computer. */
    hostLabel: string | null
    /** This computer is Windows and has a WSL host the bot could have gone on instead. */
    windowsWithWslHost: boolean
  },
  t: Translate = translate
): string {
  const { agent, hostLabel } = input
  if (hostLabel) {
    return t('bots.firstScreen.notSignedInOnHost', '{{agent}} isn’t signed in on {{host}}.', {
      agent,
      host: hostLabel
    })
  }
  return input.windowsWithWslHost
    ? t(
        'bots.firstScreen.notSignedInOnWindows',
        '{{agent}} isn’t signed in on Windows. Signed in to it in WSL? Make the bot on your WSL host instead.',
        { agent }
      )
    : t('bots.firstScreen.notSignedInHere', '{{agent}} isn’t signed in on this computer.', {
        agent
      })
}
