import { usesUnifiedLogin } from './antigravity-account-view'
import type { Translate } from '@/i18n/use-translate'
import type { AntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export function antigravityAddDisabledReason(
  t: Translate,
  {
    chats,
    chatsHere,
    state,
    listFailed,
    agyInstalled,
    expired,
    busy,
    signIn
  }: {
    chats: boolean
    chatsHere: boolean
    state: AntigravityAccountState | null
    listFailed: boolean
    agyInstalled: boolean | null
    expired: boolean
    busy: boolean
    signIn: AntigravityChatSignInControls
  }
): string | undefined {
  if (!chats) {
    return t(
      'accounts.antigravity.addWsl',
      'Sign in with agy in your WSL terminal to add an account.'
    )
  }
  if (!chatsHere) {
    return t('accounts.antigravity.addPlatform', 'Use agy in a terminal to sign in on this host.')
  }
  if (!state && listFailed) {
    return t('accounts.antigravity.loadFailed', "Couldn't load agy accounts")
  }
  if (state?.agyAdcAuth) {
    return t(
      'accounts.antigravity.addAdc',
      'This host uses gcloud. Unset AGY_ADC_AUTH to add a Google account.'
    )
  }
  if (usesUnifiedLogin(state)) {
    return t(
      'accounts.antigravity.unifiedLoginDetail',
      'Run agy login in a terminal to change accounts.'
    )
  }
  if (agyInstalled === false) {
    return t(
      'accounts.antigravity.addInstall',
      'Install the agy CLI on this host to add an account.'
    )
  }
  if (expired) {
    return t('accounts.antigravity.addExpired', 'Sign in again to the expired account first.')
  }
  if (busy) {
    return t('accounts.directory.busy', 'Wait for the account update to finish.')
  }
  if (!state || agyInstalled !== true || !signIn.known) {
    return (
      signIn.alert ||
      t('accounts.antigravity.addCheck', 'Checking Antigravity sign-in availability…')
    )
  }
  if (signIn.signInDisabled || signIn.signingIn) {
    return (
      signIn.line || t('accounts.directory.pending', 'Finish or cancel the current sign-in first.')
    )
  }
  return undefined
}
