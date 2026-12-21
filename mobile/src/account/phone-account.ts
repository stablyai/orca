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

/** Null while the service has phone sign-in switched off, or no method on: the app is then as it was before sign-in. */
export type PhoneAccountState = {
  /** The methods the service has on, so a broken one hides without an app release. */
  methods: readonly SignInMethod[]
  account: { email: string } | null
} | null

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

/** Signed out, with sign-in on. */
export function usePhoneSignInOffered(): boolean {
  return usePhoneAccountState()?.account === null
}
