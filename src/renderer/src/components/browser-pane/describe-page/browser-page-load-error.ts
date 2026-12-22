import type { BrowserPageAttachFailureReason } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type { BrowserSessionProfile } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { translate } from '@/i18n/i18n'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useAppStore } from '@/store'
import { brandName } from '../../../../../shared/quibo/branding'

export function browserPageExists(tabId: string): boolean {
  return Object.values(useAppStore.getState().browserPagesByWorkspace).some((pages) =>
    pages.some((page) => page.id === tabId)
  )
}

export function describeBrowserPageAttachFailure(
  reason: BrowserPageAttachFailureReason,
  profile?: BrowserSessionProfile
): string {
  const message =
    reason === 'cookies_incomplete'
      ? translate('auto.App.12e77cf12b', 'Session restore failed')
      : translate('browser.cookieImport.errors.readFailed', 'Could not read {{browser}} cookies.', {
          browser: brandName('Orca')
        })
  if (reason === 'keychain_locked') {
    const unlock = translate(
      'hostCopy.antigravityKeychainUnanswered',
      "The keychain didn't answer. Unlock it and try again."
    )
    return `${message} ${unlock}`
  }
  if (reason === 'keychain_unavailable') {
    const guidance =
      window.api.platform?.get().platform === 'linux'
        ? translate(
            'browser.guestRecovery.keyringUnavailable',
            'Unlock your keyring and restart Orca with --password-store=gnome-libsecret for GNOME Keyring or --password-store=kwallet6 for KWallet.'
          )
        : translate(
            'browser.guestRecovery.keychainUnavailable',
            'Set up and unlock your system keychain, then restart Orca from a signed-in desktop session.'
          )
    return `${message} ${guidance}`
  }
  const steps = [
    translate('settings.breadcrumb.settings', 'Settings'),
    translate('auto.components.settings.Settings.c46215ea03', 'Browser'),
    translate('auto.components.settings.BrowserPane.bc44903d30', 'Session & cookies'),
    ...(profile ? [translateBrowserSessionProfileLabel(profile.label, profile.id)] : []),
    translate('browser.profileCookieClear.action', 'Clear cookies…')
  ]
  return `${message} · ${steps.join(' → ')}`
}
