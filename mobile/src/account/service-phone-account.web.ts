import type { PhoneAccount } from './phone-account'

/** The phone holds the sign-in and tells a page what it shows, so a page never makes one. */
export function createServicePhoneAccount(_serviceUrl: string): PhoneAccount {
  throw new Error('a page has no sign-in of its own')
}
