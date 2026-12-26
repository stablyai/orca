// The page a bot tool's browser return ends on, once the host knows how the sign-in went.
import type { BotToolSignInFailure } from '../../../shared/bot-tool-sign-in'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { orcaCallbackOutcome } from '../../orca-profiles/cloud-auth/profile-cloud-callback-page'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

function failedLine(failure: BotToolSignInFailure): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  if (failure === 'denied') {
    return translate(
      'bots.toolOauth.callback.denied',
      'Access wasn’t allowed. You can close this tab.'
    )
  }
  if (failure === 'expired') {
    return translate(
      'bots.toolOauth.callback.expired',
      'This sign-in expired. Start again in Orca.'
    )
  }
  return translate('auth.callback.returnAndTryAgain', 'Return to Orca and try again.')
}

/** The page's second part, after the exchange: "Signed in" only once the tokens are stored. */
export function botToolSignInOutcomePage(failure: BotToolSignInFailure | null): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return failure
    ? orcaCallbackOutcome({
        ok: false,
        heading: translate('auth.callback.couldNotSignIn', 'Couldn’t sign in'),
        line: failedLine(failure)
      })
    : orcaCallbackOutcome({
        ok: true,
        heading: translate('bots.toolApp.signedIn', 'Signed in'),
        line: translate(
          'auth.callback.closeTabReturnOrca',
          'You can close this tab and return to Orca.'
        )
      })
}
