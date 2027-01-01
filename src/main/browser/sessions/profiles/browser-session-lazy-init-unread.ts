import type { SessionCookieSnapshotUnreadReason } from '../../cookies/session-restore/browser-session-cookie-snapshot-file'

export const COOKIE_RESTORE_UNREAD_ERROR = 'browser_session_cookie_restore_unread'

export function formatCookieRestoreUnreadError(
  reason: SessionCookieSnapshotUnreadReason | null
): string {
  return reason ? `${COOKIE_RESTORE_UNREAD_ERROR}:${reason}` : COOKIE_RESTORE_UNREAD_ERROR
}

export function isKeychainUnreadReason(
  reason: SessionCookieSnapshotUnreadReason | null
): reason is 'keychain_locked' | 'keychain_unavailable' {
  return reason === 'keychain_locked' || reason === 'keychain_unavailable'
}

/** Rechecks the live tracker before blocking cookie-only callers, so background clear recovery takes effect. */
export async function verifyUnreadKeychainResolvedForCookies(
  partition: string,
  cachedReason: SessionCookieSnapshotUnreadReason,
  assertActive: () => void
): Promise<void> {
  const { readSessionCookieRestoreDetail } =
    await import('../../cookies/session-restore/browser-session-cookie-save-now')
  assertActive()
  const detail = readSessionCookieRestoreDetail(partition)
  if (detail.outcome === 'unread') {
    throw new Error(formatCookieRestoreUnreadError(detail.unreadReason ?? cachedReason))
  }
  if (detail.outcome === 'aborted') {
    throw new Error('browser_session_cookie_restore_aborted')
  }
}
