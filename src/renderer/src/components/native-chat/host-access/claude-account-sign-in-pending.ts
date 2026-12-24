import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

// A login is per account, not per chat: a second press from any chat or tab would cancel the first one.
const signingIn = new Set<string>()
const listeners = createListenerSet()

/** Claims the account's sign-in; false while one is already running. */
export function beginClaudeAccountSignIn(accountId: string): boolean {
  if (signingIn.has(accountId)) {
    return false
  }
  signingIn.add(accountId)
  listeners.notify()
  return true
}

export function endClaudeAccountSignIn(accountId: string): void {
  if (signingIn.delete(accountId)) {
    listeners.notify()
  }
}

export function useClaudeAccountSigningIn(accountId: string | null): boolean {
  return useSyncExternalStore(
    listeners.subscribe,
    () => accountId !== null && signingIn.has(accountId)
  )
}
