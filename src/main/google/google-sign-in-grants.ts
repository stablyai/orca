import {
  GOOGLE_CHOICE_SERVICES,
  googleChoicesForSignIn,
  googleServiceScopes,
  grantedGoogleChoices,
  hasGmailWriteScope,
  type GoogleServiceChoice
} from '../../shared/google/google-scopes'
import type { GoogleAccountRecord } from './google-credential-store'

export function googleSignInChoices(args: {
  asked: readonly GoogleServiceChoice[]
  grantedScopes: readonly string[]
  scope: string | undefined
  previous: GoogleAccountRecord | null
  email: string
  loginHint: string | undefined
  gmailExplicit: boolean
}): GoogleServiceChoice[] {
  const { asked, grantedScopes, previous } = args
  const previousChoices = previous?.choices ?? grantedGoogleChoices(previous?.grantedScopes ?? [])
  const requested =
    !args.gmailExplicit && previousChoices.includes('gmail-readonly')
      ? asked.filter((choice) => choice !== 'gmail')
      : asked
  const choices = googleChoicesForSignIn(
    googleChoicesForSignIn(requested, previousChoices),
    grantedGoogleChoices(grantedScopes)
  )
  if (choices.includes('gmail-readonly') && !args.scope) {
    throw new Error(
      'Google did not report the granted permissions. Reconnect the account to confirm read-only Gmail access.'
    )
  }
  if (choices.includes('gmail-readonly') && hasGmailWriteScope(grantedScopes)) {
    throw new Error(
      'Google granted broader Gmail access than requested. Reconnect and allow only read-only access.'
    )
  }
  if (
    choices.includes('gmail-readonly') &&
    previous &&
    args.email.toLowerCase() !== args.loginHint?.toLowerCase()
  ) {
    const oldScopes = new Set(previous.grantedScopes)
    const newScopes = new Set(grantedScopes)
    const losesService = previousChoices
      .filter((choice) => choice !== 'gmail' && choice !== 'gmail-readonly')
      .flatMap((choice) => GOOGLE_CHOICE_SERVICES[choice])
      .flatMap((service) => googleServiceScopes(service, previousChoices))
      .some((scope) => oldScopes.has(scope) && !newScopes.has(scope))
    if (losesService) {
      throw new Error(
        'This Google account is already connected with other services. Reconnect that account to keep its existing access.'
      )
    }
  }
  return choices
}
