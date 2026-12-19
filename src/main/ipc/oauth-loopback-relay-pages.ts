import type { OauthLoopbackOutcome } from '../../shared/oauth-loopback-ipc'
import { translateMain } from '../i18n/main-i18n'
import { orcaCallbackOutcome } from '../orca-profiles/cloud-auth/profile-cloud-callback-page'

export const oauthLoopbackOutcomeHtml = ({ ok, heading, line }: OauthLoopbackOutcome): string =>
  orcaCallbackOutcome({
    ok,
    heading:
      heading ??
      (ok
        ? translateMain('bots.toolApp.signedIn', 'Signed in')
        : translateMain('auth.callback.couldNotSignIn', 'Couldn’t sign in')),
    line:
      line ??
      (ok
        ? translateMain(
            'auth.callback.closeTabReturnOrca',
            'You can close this tab and return to Quibo.'
          )
        : translateMain('auth.callback.returnAndTryAgain', 'Return to Quibo and try again.'))
  })

export const oauthLoopbackHoldPendingHtml = (): string =>
  orcaCallbackOutcome({
    ok: null,
    heading: translateMain('auth.callback.finishingInOrca', 'Finishing in Quibo'),
    line: translateMain(
      'auth.callback.checkInOrca',
      'Return to Quibo to check whether sign-in completed.'
    )
  })

export const oauthLoopbackStrayMessage = (): string =>
  translateMain('auth.callback.nothingToFinish', 'Nothing to finish here. Return to Quibo.')
