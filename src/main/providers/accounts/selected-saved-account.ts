// The saved account or auth method an agent's next launch on this host uses, where one home holds
// several (agy's): a wait for one account's usage limit lifts once another is selected.

import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import {
  agyDirectLoginRevision,
  onAgyDirectLoginChanged
} from '../../antigravity/login/agy-direct-login-revision'
import { antigravityBillingAccountId } from '../../antigravity/accounts/agy-usage-limit-accounts'
import {
  onAntigravityChatAuthChanged,
  savedChatAuthOverridesAgyHost
} from '../../antigravity/chat/antigravity-chat-route'

/** Undefined for an agent whose accounts are told apart by their homes, none selected, or one a
 *  launch is known to fail to move to. */
export function selectedSavedAccount(agent: string, savedChatAuth?: unknown): string | undefined {
  if (agent !== 'antigravity') {
    return undefined
  }
  if (savedChatAuthOverridesAgyHost(savedChatAuth)) {
    return antigravityBillingAccountId(savedChatAuth, undefined, true)
  }
  const selected = AGY_HOST_SELECTION.target()
  if (selected) {
    return selected
  }
  return selected === '' && agyDirectLoginRevision() > 0
    ? antigravityBillingAccountId(savedChatAuth, '', true)
    : undefined
}

/** Called once each new selection, direct agy login, or Antigravity sign-in method is committed; returns the unsubscribe. */
export function onSavedAccountSelected(listener: () => void): () => void {
  const stopSelection = AGY_HOST_SELECTION.onChanged((committed) => {
    if (committed()) {
      listener()
    }
  })
  const stopAuth = onAntigravityChatAuthChanged(listener)
  const stopDirectLogin = onAgyDirectLoginChanged(() => listener())
  return () => {
    stopSelection()
    stopAuth()
    stopDirectLogin()
  }
}
