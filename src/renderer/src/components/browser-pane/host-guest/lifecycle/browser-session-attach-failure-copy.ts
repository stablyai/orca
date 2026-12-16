import { translate } from '@/i18n/i18n'
import type { BrowserSessionAttachFailureCause } from '../../../../../../shared/browser/workspaces/browser-workspace-types'

export function classifyAttachFailureCause(
  reason?: string
): BrowserSessionAttachFailureCause | undefined {
  if (!reason) {
    return undefined
  }
  if (reason.includes('browser_session_cookie_restore_unread:keychain_locked')) {
    return 'keychain_locked'
  }
  if (reason.includes('browser_session_cookie_restore_unread:unsupported_format')) {
    return 'unsupported_format'
  }
  if (reason.includes('browser_session_cookie_restore_unread:invalid_rows')) {
    return 'invalid_rows'
  }
  if (reason.includes('browser_session_cookie_restore_unread')) {
    return 'snapshot_io'
  }
  if (reason.includes('browser_session_cookie_restore_incomplete')) {
    return 'cookies_incomplete'
  }
  if (reason.includes('browser_session_proxy_failed')) {
    return 'proxy_failed'
  }
  if (
    reason.includes('browser_session_cookie_restore_timeout') ||
    reason.includes('browser_session_proxy_timeout')
  ) {
    return 'timeout'
  }
  return undefined
}

export function describeAttachFailure(
  cause: BrowserSessionAttachFailureCause | undefined,
  action: 'retry' | 'reopen' = 'retry'
): string {
  if (cause === 'keychain_locked') {
    if (action === 'reopen') {
      return translate(
        'browser.guestRecovery.keychainLockedReopen',
        'Unlock your system keychain, then reopen the page. Your saved logins are unchanged.'
      )
    }
    return translate(
      'browser.guestRecovery.keychainLockedDescription',
      'Unlock your system keychain and select Retry. Your saved logins are unchanged.'
    )
  }
  if (cause === 'unsupported_format') {
    return translate(
      'browser.guestRecovery.unsupportedFormatDescription',
      'Update Orca to restore this saved session. Your saved logins are unchanged.'
    )
  }
  if (cause === 'invalid_rows') {
    return translate(
      'browser.guestRecovery.invalidRowsDescription',
      'Invalid saved cookies prevent this profile from opening. You can clear its cookies and try again. This signs you out of every site in this profile on this host.'
    )
  }
  if (cause === 'snapshot_io' || cause === 'cookies_incomplete') {
    if (action === 'reopen') {
      return translate(
        'browser.guestRecovery.sessionRestoreFailedReopen',
        'Orca could not restore all saved cookies. Reopen the page to try again.'
      )
    }
    return translate(
      'browser.guestRecovery.sessionRestoreFailedDescription',
      'Orca could not restore all saved cookies. Select Retry to try restoring the missing cookies.'
    )
  }
  if (cause === 'proxy_failed') {
    return translate(
      'browser.guestRecovery.proxyFailedDescription',
      'Orca could not apply network proxy settings for this browser profile. Check your proxy configuration and retry.'
    )
  }
  if (cause === 'timeout') {
    if (action === 'reopen') {
      return translate(
        'browser.guestRecovery.timeoutReopen',
        'Starting this browser profile took too long. Reopen the page to try again.'
      )
    }
    return translate(
      'browser.guestRecovery.timeoutDescription',
      'Starting this browser profile took too long. Select Retry to give it more time.'
    )
  }
  return translate(
    'browser.guestRecovery.failed',
    'The browser page stopped unexpectedly. Retry to restore it.'
  )
}
