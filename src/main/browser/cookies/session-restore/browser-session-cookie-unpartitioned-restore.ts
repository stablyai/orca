import type { Cookie, Session } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  cdpCookieScopeKey,
  cookieScopeKey,
  openCookieClearStore
} from '../browser-cookie-clear-store'
import { planBrowserPartitionCookieCopy } from '../browser-partition-cookie-copy'
import { withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import {
  exactCookieIdentity,
  exactCookieIdentitySet,
  liveCookieScopeKey
} from './browser-session-cookie-scopes'
import {
  admittedSessionCookieTracker,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'

const activeNativeRestoreWrites = new Set<Promise<unknown>>()
const NATIVE_WRITE_BATCH_SIZE = 8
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

// Keep sign-outs blocked through the CDP slot wait and any retry. Inserts need an exact CDP check.
const pendingScopes = new WeakMap<
  SessionCookieTracker,
  { keys: Set<string>; onChanged: SessionCookieTracker['onChanged'] }
>()

function watchRestoreScopes(tracker: SessionCookieTracker, saved: CdpCookie[]): Set<string> {
  const { target, changedScopes } = tracker
  const previous = pendingScopes.get(tracker)
  const keys = new Set<string>()
  for (const cookie of saved) {
    const key = cdpCookieScopeKey(cookie)
    if (key && (changedScopes.get(key) !== 'other' || previous?.keys.has(key))) {
      keys.add(key)
    }
  }
  // Use the tracker's single listener so stopping it also detaches a failed restore's watch.
  const listen = (listener: SessionCookieTracker['onChanged']): void => {
    if (admittedSessionCookieTracker(target) !== tracker) {
      return
    }
    target.cookies.off('changed', tracker.onChanged)
    tracker.onChanged = listener
    target.cookies.on('changed', listener)
  }
  const onChanged = previous?.onChanged ?? tracker.onChanged
  pendingScopes.set(tracker, { keys, onChanged })
  listen((event, cookie, cause, removed) => {
    onChanged(event, cookie, cause, removed)
    if (removed && cause !== 'overwrite') {
      keys.delete(liveCookieScopeKey(cookie) ?? '')
    }
  })
  const finish = (): void => {
    if (pendingScopes.get(tracker)?.keys !== keys) {
      return
    }
    for (const key of keys) {
      if (!tracker.unrestored.has(key)) {
        keys.delete(key)
      }
    }
    if (!keys.size) {
      pendingScopes.delete(tracker)
      listen(onChanged)
    }
  }
  void tracker.restored?.then(finish, finish)
  return keys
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
  // The snapshot tracker observes routed pages across the native batch, CDP slot wait and retries.
  const tracker = admittedSessionCookieTracker(target)
  return withCookieMutationLock(target, async () => {
    if (!canContinue()) {
      return { leftovers: saved, aborted: true }
    }
    const restorable = tracker && watchRestoreScopes(tracker, saved)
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
    const restoreOne = async (write: (typeof writes)[number]): Promise<void> => {
      const { url, name, value, domain, hostOnly, path, secure, httpOnly, sameSite } = write
      if (aborted || !canContinue()) {
        aborted = true
        return
      }
      const key = cookieScopeKey(name, domain, path, hostOnly ?? false)
      if (!key || present.has(key) || tracker?.changedScopes.has(key)) {
        return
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

    // The copy plan deduplicates unpartitioned scopes in snapshot order.
    for (let i = 0; i < writes.length && !aborted; i += NATIVE_WRITE_BATCH_SIZE) {
      const batch = writes.slice(i, i + NATIVE_WRITE_BATCH_SIZE)
      const results = await Promise.allSettled(batch.map(restoreOne))
      // Drain siblings before a synchronous failure releases the mutation lock.
      for (const result of results) {
        if (result.status === 'rejected') {
          throw result.reason
        }
      }
    }
    if (!canContinue()) {
      aborted = true
    }
    // Inserts may be partitioned twins. Let CDP check their identity without replaying sign-outs.
    const leftovers = saved.filter((cookie) => {
      const key = cdpCookieScopeKey(cookie)
      return (
        !key ||
        ((!restorable || restorable.has(key)) && (cookie.partitionKey || !restored.has(key)))
      )
    })
    return { leftovers, aborted }
  })
}

async function mergeRestoredCookies(
  target: Session,
  saved: CdpCookie[],
  canRestore: (key: string) => boolean
): Promise<number> {
  return withCookieMutationLock(target, async () => {
    const store = openCookieClearStore(target)
    const changed = new Set<string>()
    const onChanged = (_event: Electron.Event, cookie: Cookie): void => {
      const key = liveCookieScopeKey(cookie)
      if (key) {
        changed.add(key)
      }
    }
    target.cookies.on('changed', onChanged)
    try {
      const { writes } = planBrowserPartitionCookieCopy(saved, await store.readAllCdpCookies(), {
        sameJar: true
      })
      let copied = 0
      let refreshed: ReadonlySet<string> | undefined
      for (const identity of writes) {
        const key = cdpCookieScopeKey(identity)
        if (!key || !canRestore(key)) {
          continue
        }
        // A new insert since the CDP read might be the live login or a partitioned twin.
        if (changed.has(key)) {
          changed.clear()
          refreshed = exactCookieIdentitySet(await store.readAllCdpCookies())
          if (changed.has(key) || !canRestore(key)) {
            continue
          }
        }
        if (refreshed?.has(exactCookieIdentity(identity) ?? '')) {
          continue
        }
        try {
          await store.writeCookieIdentity(identity)
          copied++
        } catch {
          // Verify missing identities below, including a write whose reply was lost.
        }
      }
      return copied
    } finally {
      target.cookies.off('changed', onChanged)
      store.dispose()
    }
  })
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
  const tracker = admittedSessionCookieTracker(target)
  const pending = tracker && pendingScopes.get(tracker)
  const canRestore = (key: string): boolean =>
    !isStopped() && (pending ? pending.keys.has(key) : tracker?.changedScopes.get(key) !== 'other')
  try {
    const copied = await mergeRestoredCookies(target, saved, canRestore)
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
  const restorable = (): CdpCookie[] =>
    saved.filter(
      (cookie) =>
        canRestore(cdpCookieScopeKey(cookie) ?? '') && exactCookieIdentity(cookie) !== null
    )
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
      return restorable().filter((cookie) => !present.has(exactCookieIdentity(cookie) ?? ''))
    } finally {
      signal?.removeEventListener('abort', onAbort)
      store.dispose()
    }
  } catch {
    return restorable()
  }
}
