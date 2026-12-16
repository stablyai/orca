import type { Cookie, Session } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  cdpCookieScopeKey,
  cookieScopeKey,
  openCookieClearStore
} from '../browser-cookie-clear-store'
import {
  mergeCdpCookiesIntoSession,
  planBrowserPartitionCookieCopy
} from '../browser-partition-cookie-copy'
import { withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import {
  exactCookieIdentity,
  exactCookieIdentitySet,
  liveCookieScopeKey
} from './browser-session-cookie-scopes'

const activeNativeRestoreWrites = new Set<Promise<unknown>>()
const NATIVE_WRITE_DRAIN_DEADLINE_MS = 500

/** Bounds the drain of already-issued native `cookies.set` calls during quit shutdown. */
export async function drainActiveNativeRestoreWrites(
  deadlineMs = NATIVE_WRITE_DRAIN_DEADLINE_MS
): Promise<void> {
  if (activeNativeRestoreWrites.size === 0) {
    return
  }
  await withTimeout(Promise.allSettled(activeNativeRestoreWrites), deadlineMs, undefined)
}

type UnpartitionedRestoreResult = {
  leftovers: CdpCookie[]
  aborted: boolean
}

/**
 * Why Electron's cookies API: it needs no hidden renderer per profile, which made launch wait
 * about 70 ms per profile. It drops partition keys, so it returns what only CDP can write:
 * partitioned cookies and any whose scope the jar already holds (perhaps as a partitioned twin).
 */
export async function restoreUnpartitionedCookies(
  target: Session,
  saved: CdpCookie[],
  options: { canContinue?: () => boolean } = {}
): Promise<UnpartitionedRestoreResult> {
  const canContinue = options.canContinue ?? (() => true)
  if (!canContinue()) {
    return { leftovers: saved, aborted: true }
  }
  // A routed page can start signing in before the batch finishes. Live changes win, including removals.
  const observed = new Set<string>()
  const removals = new Set<string>()
  const onChanged = (
    _event: Electron.Event,
    cookie: Cookie,
    cause: string,
    removed: boolean
  ): void => {
    const key = liveCookieScopeKey(cookie)
    if (key) {
      observed.add(key)
      if (removed && cause !== 'overwrite') {
        removals.add(key)
      }
    }
  }
  target.cookies.on('changed', onChanged)
  return withCookieMutationLock(target, async () => {
    if (!canContinue()) {
      return { leftovers: saved, aborted: true }
    }
    const present = new Set((await target.cookies.get({})).map(liveCookieScopeKey))
    if (!canContinue()) {
      return { leftovers: saved, aborted: true }
    }
    const { writes } = planBrowserPartitionCookieCopy(
      saved.filter((cookie) => !cookie.partitionKey),
      [],
      { sameJar: true }
    )
    const restored = new Set<string>()
    let aborted = false
    for (const { url, name, value, domain, hostOnly, path, secure, httpOnly, sameSite } of writes) {
      if (!canContinue()) {
        aborted = true
        break
      }
      const key = cookieScopeKey(name, domain, path, hostOnly ?? false)
      if (!key || present.has(key) || observed.has(key)) {
        continue
      }
      const writePromise = target.cookies.set({
        url,
        name,
        value,
        ...(hostOnly ? {} : { domain }),
        path,
        secure,
        httpOnly,
        sameSite
      })
      activeNativeRestoreWrites.add(writePromise)
      try {
        await writePromise
        restored.add(key)
      } catch (error) {
        console.warn('[browser-session-cookies] Could not restore cookie', name, error)
      } finally {
        activeNativeRestoreWrites.delete(writePromise)
      }
    }
    if (!canContinue()) {
      aborted = true
    }
    // Inserts may be partitioned twins. Let CDP check their identity without replaying sign-outs.
    const leftovers = saved.filter((cookie) => {
      const key = cdpCookieScopeKey(cookie)
      return cookie.partitionKey || !key || (!restored.has(key) && !removals.has(key))
    })
    return { leftovers, aborted }
  }).finally(() => target.cookies.off('changed', onChanged))
}

/**
 * Writes over CDP what Electron's API could not. Returns the saved cookies the jar still lacks
 * afterwards, by exact identity, so a twin that did land isn't kept over its live value; all of
 * them when that can't be checked. Why never one without an exact identity: nothing can write it
 * back or show it live, so it would be kept as saved, and added to, on every launch.
 */
export async function restoreLeftoverCookies(
  target: Session,
  saved: CdpCookie[],
  label: string,
  signal?: AbortSignal,
  canContinue?: () => boolean
): Promise<CdpCookie[]> {
  const isStopped = (): boolean => Boolean(signal?.aborted || (canContinue && !canContinue()))
  if (isStopped()) {
    return []
  }
  try {
    const { copied } = await mergeCdpCookiesIntoSession(saved, target, {
      sameJar: true
    })
    if (isStopped() || copied === saved.length) {
      return []
    }
  } catch (error) {
    if (isStopped()) {
      return []
    }
    console.warn('[browser-session-cookies] Restore failed for', label, error)
  }
  if (isStopped()) {
    return []
  }
  const restorable = saved.filter((cookie) => exactCookieIdentity(cookie) !== null)
  try {
    const store = openCookieClearStore(target)
    const onAbort = (): void => store.dispose()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const live = await store.readAllCdpCookies()
      if (isStopped()) {
        return []
      }
      const present = exactCookieIdentitySet(live)
      return restorable.filter((cookie) => !present.has(exactCookieIdentity(cookie) ?? ''))
    } finally {
      signal?.removeEventListener('abort', onAbort)
      store.dispose()
    }
  } catch {
    return isStopped() ? [] : restorable
  }
}
