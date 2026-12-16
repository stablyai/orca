import type {
  BrowserDownloadFinishedEvent,
  BrowserPermissionDeniedEvent,
  BrowserPopupEvent
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import type { BrowserLoadError } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { isChromiumCertificateErrorCode } from '../../../../../shared/browser/certificate-trust/browser-certificate-errors'
import { browserCertificateFailureReason } from '../../../../../shared/browser/certificate-trust/browser-certificate-failure-match'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '../host-guest/recovery/browser-page-guest-recovery'
import {
  BROWSER_LOAD_FAILURE_COPY as COPY,
  formatBrowserLoadFailureText,
  type BrowserLoadFailureCopyId,
  type BrowserLoadFailureDescription
} from '../../../../../shared/browser/navigation/browser-load-failure'

type BrowserLoadErrorLike = BrowserLoadError | null

// Unknown Chromium permissions keep their raw name instead of disappearing behind invented copy.
function humanizePermission(permission: string, t: Translate = translate): string {
  switch (permission) {
    case 'media':
      return t('browser.notices.permission.media', 'camera or microphone access')
    case 'pointerLock':
      return t('browser.notices.permission.pointerLock', 'pointer lock')
    case 'storage-access':
      return t(
        'browser.notices.permission.storageAccess',
        'access to its own cookies and storage while embedded on this page'
      )
    case 'top-level-storage-access':
      return t(
        'browser.notices.permission.topLevelStorageAccess',
        'cookie access on behalf of an embedded site'
      )
    case 'geolocation':
      return t('browser.notices.permission.geolocation', 'your location')
    case 'notifications':
      return t('browser.notices.permission.notifications', 'notifications')
    case 'clipboard-read':
      return t('browser.notices.permission.clipboardRead', 'access to your clipboard')
    case 'idle-detection':
      return t('browser.notices.permission.idleDetection', 'permission to detect when you are idle')
    case 'display-capture':
      return t('browser.notices.permission.displayCapture', 'permission to capture your screen')
    case 'window-management':
      return t(
        'browser.notices.permission.windowManagement',
        'screen information and multi-screen window placement'
      )
    case 'keyboardLock':
      return t('browser.notices.permission.keyboardLock', 'permission to capture keyboard input')
    case 'openExternal':
      return t('browser.notices.permission.openExternal', 'permission to open a link outside Orca')
    case 'fileSystem':
      return t('browser.notices.permission.fileSystem', 'access to your files or folders')
    case 'hid':
      return t('browser.notices.permission.hid', 'access to a connected human interface device')
    case 'usb':
      return t('browser.notices.permission.usb', 'access to a USB device')
    case 'serial':
      return t('browser.notices.permission.serial', 'access to a serial device')
    case 'midi':
      return t('browser.notices.permission.midi', 'access to your MIDI devices')
    case 'midiSysex':
      return t('browser.notices.permission.midiSysex', 'access to system-exclusive MIDI messages')
    case 'mediaKeySystem':
      return t('browser.notices.permission.mediaKeySystem', 'access to protected media playback')
    case 'speaker-selection':
      return t(
        'browser.notices.permission.speakerSelection',
        'permission to choose an audio output device'
      )
    default:
      return permission
  }
}

export function formatPermissionNotice(
  event: BrowserPermissionDeniedEvent,
  t: Translate = translate
): string {
  const permission = humanizePermission(event.permission, t)
  if (event.origin === 'unknown') {
    return t(
      'browser.notices.permission.deniedFromThisPage',
      'This page asked for {{permission}}, and Orca denied it.',
      { permission }
    )
  }
  return t(
    'browser.notices.permission.deniedFromOrigin',
    '{{origin}} asked for {{permission}}, and Orca denied it.',
    { origin: event.origin, permission }
  )
}

export function formatPopupNotice(
  event: BrowserPopupEvent,
  t: Translate = translate
): string | null {
  if (event.action === 'opened-in-orca') {
    return null
  }
  if (event.action === 'opened-external') {
    if (event.origin === 'unknown') {
      return t(
        'browser.notices.popup.openedExternalFromSite',
        'A site opened a new window in your default browser.'
      )
    }
    return t(
      'browser.notices.popup.openedExternalFromOrigin',
      '{{origin}} opened a new window in your default browser.',
      { origin: event.origin }
    )
  }
  if (event.origin === 'unknown') {
    return t(
      'browser.notices.popup.blockedFromSite',
      'A site tried to open a popup Orca does not support here.'
    )
  }
  return t(
    'browser.notices.popup.blockedFromOrigin',
    '{{origin}} tried to open a popup Orca does not support here.',
    { origin: event.origin }
  )
}

export function formatDownloadFinishedNotice(event: BrowserDownloadFinishedEvent): string {
  if (event.status === 'completed') {
    return event.savePath ? `Downloaded to ${event.savePath}.` : 'Download complete.'
  }
  if (event.status === 'failed') {
    return event.error ?? 'Download failed.'
  }
  return event.error ?? 'Download canceled.'
}

export function formatByteCount(bytes: number | null): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return null
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (Math.round(value) >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(Math.round(value * 10) >= 100 ? 0 : 1)} ${units[unitIndex]}`
}

export function attachFailureTitle(
  cause: BrowserLoadError['cause'],
  t: Translate = translate
): string {
  if (cause === 'keychain_locked') {
    return t('browser.guestRecovery.keychainLockedTitle', 'Keychain is locked')
  }
  if (cause === 'unsupported_format') {
    return t(
      'browser.guestRecovery.unsupportedFormatTitle',
      'Saved session requires a newer version of Orca'
    )
  }
  if (cause === 'invalid_rows') {
    return t('browser.guestRecovery.invalidRowsTitle', 'Saved cookies are invalid')
  }
  if (cause === 'snapshot_io' || cause === 'cookies_incomplete') {
    return t('browser.guestRecovery.sessionRestoreFailedTitle', 'Could not restore saved session')
  }
  if (cause === 'proxy_failed') {
    return t('browser.guestRecovery.proxyFailedTitle', 'Proxy settings failed')
  }
  if (cause === 'timeout') {
    return t('browser.guestRecovery.timeoutTitle', 'Browser session timed out')
  }
  return t('browser.guestRecovery.title', 'Browser page stopped')
}

export function formatLoadFailureTitle(
  loadError: BrowserLoadError,
  failure: BrowserLoadFailureDescription,
  t: Translate = translate
): string {
  if (isChromiumCertificateErrorCode(loadError.code)) {
    return t('browser.loadFailure.connectionNotSecure', "Connection isn't secure")
  }
  if (loadError.code === BROWSER_GUEST_RECOVERY_ERROR_CODE) {
    return attachFailureTitle(loadError.cause, t)
  }
  return formatLoadFailureNetworkText(loadError, failure).title
}

export function formatLoadFailureDescription(
  loadError: BrowserLoadError,
  failure: BrowserLoadFailureDescription,
  sshRouted = false,
  t: Translate = translate
): string | null {
  if (loadError.code === BROWSER_GUEST_RECOVERY_ERROR_CODE) {
    return loadError.description
  }
  if (isChromiumCertificateErrorCode(loadError.code)) {
    const host = failure.host ?? 'this address'
    const reason = browserCertificateFailureReason(loadError.code)
    if (reason === 'name-mismatch') {
      return t(
        'browser.loadFailure.certificateNameMismatch',
        "The certificate doesn't match {{value0}}.",
        { value0: host }
      )
    }
    if (reason === 'date-invalid') {
      return t(
        'browser.loadFailure.certificateDateInvalid',
        "The certificate for {{value0}} isn't valid at the current date and time.",
        { value0: host }
      )
    }
    if (reason === 'authority-invalid') {
      return t(
        'browser.loadFailure.certificateAuthorityInvalid',
        "Orca doesn't trust the authority that issued the certificate for {{value0}}.",
        { value0: host }
      )
    }
    return t(
      'browser.loadFailure.certificateVerificationFailed',
      "Orca couldn't verify the certificate for {{value0}}.",
      { value0: host }
    )
  }
  if (sshRouted && failure.kind === 'not-running') {
    return t('browser.loadFailure.notRunningSshDescription', COPY.notRunningSshDescription)
  }
  if (sshRouted && failure.kind === 'other') {
    return t(
      'browser.loadFailure.sshRoutedHint',
      "This page browses through the workspace's SSH host — the host may be disconnected or unable to reach this site."
    )
  }
  return formatLoadFailureNetworkText(loadError, failure).description
}

// Each piece whole, with its English as the fallback, so the catalog extractor sees every key.
const LOAD_FAILURE_PIECES: Record<BrowserLoadFailureCopyId, (values: { host: string }) => string> =
  {
    notRunningTitle: (v) =>
      translate('browser.loadFailure.notRunningTitle', COPY.notRunningTitle, v),
    notRunningDescription: () =>
      translate('browser.loadFailure.notRunningDescription', COPY.notRunningDescription),
    refusedTitle: (v) => translate('browser.loadFailure.refusedTitle', COPY.refusedTitle, v),
    refusedDescription: () =>
      translate('browser.loadFailure.refusedDescription', COPY.refusedDescription),
    dnsTitle: (v) => translate('browser.loadFailure.dnsTitle', COPY.dnsTitle, v),
    dnsDescription: () => translate('browser.loadFailure.dnsDescription', COPY.dnsDescription),
    offlineTitle: () => translate('browser.loadFailure.offlineTitle', COPY.offlineTitle),
    timeoutTitle: (v) => translate('browser.loadFailure.timeoutTitle', COPY.timeoutTitle, v),
    resetTitle: (v) => translate('browser.loadFailure.resetTitle', COPY.resetTitle, v),
    routeDownTitle: () => translate('browser.loadFailure.routeDownTitle', COPY.routeDownTitle),
    blockedTitle: (v) => translate('browser.loadFailure.blockedTitle', COPY.blockedTitle, v),
    blockedDescription: () =>
      translate('browser.loadFailure.blockedDescription', COPY.blockedDescription),
    routeDownDescription: () =>
      translate('browser.loadFailure.routeDownDescription', COPY.routeDownDescription),
    otherTitle: (v) =>
      translate('browser.loadFailure.cantReachHost', "Can't reach {{value0}}", {
        value0: v.host
      }),
    otherTitleWithoutHost: () =>
      translate('browser.loadFailure.cantLoadPage', COPY.otherTitleWithoutHost),
    waiting: () => translate('browser.loadFailure.waiting', COPY.waiting),
    waitingForServer: () =>
      translate('browser.loadFailure.waitingForServer', COPY.waitingForServer),
    notRunningSshDescription: () =>
      translate('browser.loadFailure.notRunningSshDescription', COPY.notRunningSshDescription),
    waitingForHost: () => translate('browser.loadFailure.waitingForHost', COPY.waitingForHost),
    waitingForNetwork: () =>
      translate('browser.loadFailure.waitingForNetwork', COPY.waitingForNetwork)
  }

export function translateLoadFailurePiece(id: BrowserLoadFailureCopyId): string {
  return LOAD_FAILURE_PIECES[id]({ host: '' })
}

function formatLoadFailureNetworkText(
  loadError: BrowserLoadError,
  failure: BrowserLoadFailureDescription
): { title: string; description: string | null } {
  return formatBrowserLoadFailureText(loadError, failure, (id, values) =>
    LOAD_FAILURE_PIECES[id](values)
  )
}

export function isCertificateLoadError(loadError: BrowserLoadErrorLike): boolean {
  return Boolean(loadError && isChromiumCertificateErrorCode(loadError.code))
}
