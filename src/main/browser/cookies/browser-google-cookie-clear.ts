import { BrowserError } from '../browser-error'
import { COOKIE_RESTORE_INCOMPLETE_ERROR } from '../sessions/profiles/browser-session-lazy-init-state'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { session, type Cookies } from 'electron'
import type { GoogleCookieClearResult } from '../../../shared/browser/cookies/browser-google-cookie-clear'
import { withCookieMutationLock } from './mutation/cookie-mutation-lock'
import { clearCookiesDurably } from './session-restore/browser-session-cookie-clear'
import { snapshotPath } from './session-restore/browser-session-cookie-snapshot-file'
import { cookieRemovalUrl } from './storage/cookie-removal-url'
import { isGoogleCookieDomain } from './policy/cookie-import-exclusions'
import { normalizeCookieDomain } from './policy/cookie-domain-normalization'

export async function clearGoogleCookies(
  target: { cookies: Pick<Cookies, 'get' | 'remove'> },
  validate: () => void = () => {}
): Promise<GoogleCookieClearResult> {
  return withCookieMutationLock(target, async () => {
    validate()
    try {
      const googleCookies = (await target.cookies.get({})).filter((cookie) =>
        isGoogleCookieDomain(cookie.domain ?? '')
      )
      validate()
      if (googleCookies.length === 0) {
        return 'empty'
      }
      const selectors = new Map<string, { url: string; name: string }>()
      for (const cookie of googleCookies) {
        const domain = normalizeCookieDomain(cookie.domain ?? '')
        if (!domain) {
          continue
        }
        const url = cookieRemovalUrl(cookie, domain)
        selectors.set(JSON.stringify([url, cookie.name]), { url, name: cookie.name })
      }
      for (const { url, name } of selectors.values()) {
        validate()
        // An omitted partition selector removes every partition, including opaque ones.
        await target.cookies.remove(url, name).catch(() => {})
      }
      const remaining = (await target.cookies.get({})).some((cookie) =>
        isGoogleCookieDomain(cookie.domain ?? '')
      )
      validate()
      return remaining ? 'remaining' : 'cleared'
    } catch {
      return 'unverified'
    }
  })
}

export async function clearGoogleCookiesFromPartition(
  partition: string,
  validate?: () => void,
  filePath?: string
): Promise<GoogleCookieClearResult> {
  // Join or start the restore, then fence retries before yielding, through the snapshot commit.
  const ready = browserSessionRegistry.ensureSessionInitialized?.(partition, {
    readiness: 'cookies'
  })
  const release = browserSessionRegistry.beginCookieClear?.(partition)
  try {
    await ready?.catch((error: unknown) => {
      if (!(error instanceof Error && error.message === COOKIE_RESTORE_INCOMPLETE_ERROR)) {
        throw error
      }
    })
    if (release === null) {
      return 'unverified'
    }
    return await clearRestoredGoogleCookies(partition, validate, filePath)
  } finally {
    release?.()
  }
}

async function clearRestoredGoogleCookies(
  partition: string,
  validate?: () => void,
  filePath?: string
): Promise<GoogleCookieClearResult> {
  const target = session.fromPartition(partition)
  const isAuthorized = (): boolean => {
    if (!validate) {
      return true
    }
    try {
      validate()
      return true
    } catch {
      return false
    }
  }
  // A clear revoked midway (the profile or route changed) reports 'unverified' and persists nothing.
  const { result, persisted } = await clearCookiesDurably(
    target,
    (cookie) => isGoogleCookieDomain(cookie.domain ?? ''),
    () => clearGoogleCookies(target, validate),
    (live) => live !== 'unverified',
    { isAuthorized, filePath }
  )
  // The saved session cookies may still sign Google back in on restart: not a success.
  return persisted || (result !== 'cleared' && result !== 'empty') ? result : 'unverified'
}

export function clearGoogleCookiesForRuntimeProfile(
  params: { profileId: string; executorRuntimeId: string },
  actualExecutorRuntimeId: string
): Promise<GoogleCookieClearResult> {
  if (params.executorRuntimeId !== actualExecutorRuntimeId) {
    throw new BrowserError('invalid_argument', 'The browser profile connection changed. Try again.')
  }
  const profile = browserSessionRegistry.getProfile(params.profileId)
  if (!profile) {
    throw new BrowserError('invalid_argument', 'Browser profile not found')
  }
  return clearGoogleCookiesFromPartition(
    profile.partition,
    () => {
      if (browserSessionRegistry.getProfile(params.profileId)?.partition !== profile.partition) {
        throw new BrowserError('invalid_argument', 'Browser profile not found')
      }
    },
    snapshotPath(profile.id)
  )
}
