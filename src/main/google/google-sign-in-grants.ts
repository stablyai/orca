import {
  GOOGLE_SERVICES,
  googleChoicesForSignIn,
  googleServiceScopes,
  googleSignInScopes,
  grantedGoogleChoices,
  hasGmailWriteScope,
  type GoogleServiceChoice
} from '#shared/google/google-scopes'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import type { GoogleAccountRecord } from './google-credential-store'

export function googleSignInChoices(args: {
  asked: readonly GoogleServiceChoice[]
  grantedScopes: readonly string[]
  scope: string | undefined
  previous: GoogleAccountRecord | null
  email: string
  loginHint: string | undefined
  gmailExplicit: boolean
  implicitDefault?: boolean
  olderPhone?: boolean
}): GoogleServiceChoice[] {
  const { asked, grantedScopes, previous } = args
  const previousChoices = previous?.choices ?? grantedGoogleChoices(previous?.grantedScopes ?? [])
  if (
    args.olderPhone &&
    args.gmailExplicit &&
    asked.includes('gmail') &&
    previousChoices.includes('gmail-readonly')
  ) {
    throw new HostCopyError('googleReadOnlyPhoneUpdateRequired')
  }
  const requested =
    !args.gmailExplicit && previousChoices.includes('gmail-readonly')
      ? asked.filter((choice) => choice !== 'gmail')
      : asked
  const choices = googleChoicesForSignIn(
    googleChoicesForSignIn(requested, previousChoices),
    grantedGoogleChoices(grantedScopes)
  )
  const askedGmail = asked.find((choice) => choice === 'gmail' || choice === 'gmail-readonly')
  const savedGmail = previousChoices.length
    ? previousChoices.find((choice) => choice === 'gmail' || choice === 'gmail-readonly')
    : 'gmail'
  const retry =
    args.implicitDefault &&
    askedGmail !== savedGmail &&
    (askedGmail === 'gmail-readonly' || savedGmail === 'gmail-readonly')
  if (
    (askedGmail === 'gmail-readonly' || (!retry && choices.includes('gmail-readonly'))) &&
    !args.scope
  ) {
    throw new HostCopyError('googleReadOnlyGrantUnconfirmed')
  }
  if (
    (askedGmail === 'gmail-readonly' || (!retry && choices.includes('gmail-readonly'))) &&
    hasGmailWriteScope(grantedScopes)
  ) {
    throw new HostCopyError('googleReadOnlyGrantTooBroad')
  }
  if (previous && (retry || choices.includes('gmail-readonly'))) {
    const oldScopes = new Set(previous.grantedScopes)
    const newScopes = new Set(grantedScopes)
    const requestedScopes = new Set(googleSignInScopes(asked))
    const oldGranted = grantedGoogleChoices(previous.grantedScopes)
    const newGranted = grantedGoogleChoices(grantedScopes)
    const losesGmail =
      oldGranted.some((choice) => choice === 'gmail' || choice === 'gmail-readonly') &&
      !newGranted.some((choice) => choice === 'gmail' || choice === 'gmail-readonly')
    const losesService = GOOGLE_SERVICES.filter((service) => service !== 'gmail')
      .flatMap((service) => googleServiceScopes(service, previousChoices))
      .some(
        (scope) =>
          oldScopes.has(scope) && !newScopes.has(scope) && (!retry || requestedScopes.has(scope))
      )
    if (losesGmail || losesService) {
      throw new HostCopyError('googleExistingGrantAtRisk')
    }
  }
  if (retry) {
    throw new HostCopyError('googleExistingGrantAtRisk', { retryAccount: args.email })
  }
  if (previous) {
    const previousGmail = previousChoices.find(
      (choice) => choice === 'gmail' || choice === 'gmail-readonly'
    )
    const nextGmail = choices.find((choice) => choice === 'gmail' || choice === 'gmail-readonly')
    if (
      args.loginHint &&
      args.email.toLowerCase() !== args.loginHint.toLowerCase() &&
      previousGmail &&
      nextGmail &&
      previousGmail !== nextGmail
    ) {
      throw new HostCopyError('googleExistingGrantAtRisk')
    }
  }
  return choices
}
