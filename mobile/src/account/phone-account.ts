import { useSyncExternalStore } from 'react'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../src/shared/orca-profiles/account-deletion'
import { noAccountDeletion } from './phone-account-deletion'
import { PhoneAccountStore, type PhoneSession } from './phone-account-store'
import { createServicePhoneAccount } from './service-phone-account'
import { signInServiceUrl } from './sign-in-service-url'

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
  /** The service ended the sign-in since the app started, and nobody here asked for it. */
  signedOutByService: boolean
  /** Why the last sign-in failed, for one that ended after the system closed the app; the next `signIn` clears it. */
  lastProblem: SignInProblem | null
}

/**
 * `off`: switched off, or no method on, and the app is as it was before sign-in. `unknown`: not known
 * yet; it must turn into one of the others soon, without a connection too, as a new phone waits on it.
 */
export type PhoneAccountState = 'unknown' | 'off' | PhoneAccountOn

/**
 * What a request to Orca Cloud needs. `unavailable` says nothing about being signed in: no connection,
 * the phone's storage can't be read, or sign-in is off. Never log one.
 */
export type PhoneToken =
  | ({ status: 'ok' } & Pick<PhoneSession, 'userId' | 'accessToken' | 'phoneKey' | 'phonePass'>)
  | { status: 'signed-out' | 'unavailable' }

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
  /** The one way to a token. Pass the token that was just refused to get a newer one. */
  freshToken: (refusedToken?: string) => Promise<PhoneToken>
  /** The sign-in as it is stored, without asking the service. Its pass outlives its token by an hour. */
  heldSession: () => Pick<PhoneSession, 'accessToken' | 'phoneKey' | 'phonePass'> | null
  /**
   * Finishes a sign-in whose page came back through a link; any other link is ignored. Gives the problem
   * to show, once, when no open sheet is waiting to show it.
   */
  takeReturn: (url: string) => Promise<SignInProblem | null>
  /**
   * Names this phone's sign-in by its public key, which no later one ever has again. Null when signed
   * out; undefined while that can't be told, as before `load` or after the phone lost what it stored.
   */
  signInKey: () => string | null | undefined
  /** False while the stored sign-in can't be read. */
  load: () => Promise<boolean>
  /** Runs while the app does; returns its stop. */
  start: () => () => void
}

const OFF: PhoneAccount = {
  getState: () => 'off',
  subscribe: () => () => {},
  signIn: async () => 'failed',
  signOut: async () => {},
  ...noAccountDeletion,
  freshToken: async () => ({ status: 'unavailable' }),
  heldSession: () => null,
  takeReturn: async () => null,
  signInKey: () => undefined,
  load: async () => false,
  start: () => () => {}
}

export const phoneAccount = signInServiceUrl ? createServicePhoneAccount(signInServiceUrl) : OFF

// Observers cannot reuse the service's process-local sign-in across account switches.
export async function storedSignIn() {
  if (!signInServiceUrl) {
    return null
  }
  const snapshot = new PhoneAccountStore()
  const session = (await snapshot.load()) && snapshot.current.session
  return session
    ? { publicKeyB64: session.phoneKey.publicKeyB64, pass: session.phonePass?.token }
    : null
}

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
