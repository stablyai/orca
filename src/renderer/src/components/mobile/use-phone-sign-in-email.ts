import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { phoneSignInEmail } from '#shared/orca-profiles/phone-sign-in-availability'

/** The account a phone signs in to so it can open this computer; null while phones can't. */
export function usePhoneSignInEmail(): string | null {
  const email = useAppStoreKey('orcaProfileAuthStatus', phoneSignInEmail)
  // A failed read keeps the last status, which may name an account that was signed out since.
  const readFailed = useAppStoreKey('orcaProfileAuthStatusError', Boolean)
  return readFailed || isPairedWebClientWindow() ? null : email
}
