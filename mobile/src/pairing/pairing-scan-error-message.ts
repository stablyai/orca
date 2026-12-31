import type { Translate } from '../i18n/mobile-i18n'
import { isExpiredPairingCode } from './pairing'
import { expiredCodeMessage } from './expired-code-message'

function isOrcaInstallUrl(data: string): boolean {
  try {
    const url = new URL(data.trim())
    const path = url.pathname.replace(/\/$/, '')
    switch (url.origin) {
      case 'https://apps.apple.com':
        return /^\/(?:[a-z]{2}\/)?app\/(?:[^/]+\/)?id6766130217$/.test(path)
      // onorca.dev: desktops released before the move to orca.dev show the old host.
      case 'https://orca.dev':
      case 'https://www.orca.dev':
      case 'https://www.onorca.dev':
      case 'https://onorca.dev':
        return path === '/download/android'
      // Older desktops offered TestFlight and versioned APK downloads.
      case 'https://testflight.apple.com':
        return path === '/join/YjeGMQBA'
      case 'https://github.com':
        return /^\/stablyai\/orca\/releases\/download\/mobile-android-v[^/]+\/app-release\.apk$/.test(
          path
        )
      default:
        return false
    }
  } catch {
    return false
  }
}

export function getPairingScanErrorMessage(data: string, t: Translate): string {
  if (isOrcaInstallUrl(data)) {
    return t(
      'app.pairScan.downloadCodeScanned',
      'That’s the download code. Scan the pairing code in Settings → Mobile on your computer.'
    )
  }
  return isExpiredPairingCode(data)
    ? expiredCodeMessage(t)
    : t('app.pairScan.invalidQrCode', 'Not a valid Orca QR code')
}
