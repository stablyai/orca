import { useSyncExternalStore } from 'react'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../src/shared/orca-profiles/account-deletion'
import { standInPhoneAccount } from './stand-in-phone-account'

export type SignInMethod = 'apple' | 'google' | 'github' | 'email' | 'company'

export type SignInRequest =
  | { method: Exclude<SignInMethod, 'company'> }
  | { method: 'company'; workEmail: string }

/** `company-required`: the account's company allows only company sign-in. `unknown-company`: no company uses that email's domain. */
export type SignInResult =
  | 'signed-in'
  | 'cancelled'
  | 'company-required'
  | 'unknown-company'
  | 'unreachable'
  | 'failed'

export type SignInProblem = Exclude<SignInResult, 'signed-in' | 'cancelled'>

/** Sign-in as the service has it on. */
export type PhoneAccountOn = {
  /** The methods the service has on, so a broken one hides without an app release. */
  methods: readonly SignInMethod[]
  account: { email: string } | null
  /** Why the last sign-in failed, for one that ended after the system closed the app; the next `signIn` clears it. */
  lastProblem: SignInProblem | null
}

/**
 * `off`: switched off, or no method on, and the app is as it was before sign-in. `unknown`: not known
 * yet; it must turn into one of the others soon, without a connection too, as a new phone waits on it.
 */
export type PhoneAccountState = 'unknown' | 'off' | PhoneAccountOn

/** All the screens know of the account; how a method's page opens and returns stays behind `signIn`. */
export type PhoneAccount = {
  /** The same object until something changes. */
  getState: () => PhoneAccountState
  subscribe: (listener: () => void) => () => void
  /** Settles when the sign-in ends; `signed-in` only once the state holds the account. */
  signIn: (request: SignInRequest) => Promise<SignInResult>
  signOut: () => Promise<void>
  previewDeletion: () => Promise<AccountDeletionPreviewResult>
  /** Signs this phone out once deletion has started. */
  startDeletion: (email: string) => Promise<AccountDeletionStartResult>
}

export const phoneAccount: PhoneAccount = standInPhoneAccount

export function usePhoneAccountState(): PhoneAccountState {
  return useSyncExternalStore(phoneAccount.subscribe, phoneAccount.getState)
}

/** The account's side of the state; null while sign-in is off or not known yet. */
export function usePhoneAccountOn(): PhoneAccountOn | null {
  return accountOn(usePhoneAccountState())
}

export function accountOn(state: PhoneAccountState): PhoneAccountOn | null {
  return typeof state === 'string' ? null : state
}

/** Whether a phone with no computer starts on the sign-in screen, or waits there to learn if it does. */
export function startsWithSignIn(state: PhoneAccountState): boolean {
  return state === 'unknown' || accountOn(state)?.account === null
}
