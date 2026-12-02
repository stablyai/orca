import { session, type Session } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import {
  withCookieImportSourceLock,
  withCookieMutationLock
} from '../mutation/cookie-mutation-lock'
import { groupByScope, noteScopeChange } from './browser-session-cookie-scopes'
import { scheduleSave, writeTrackedSnapshot } from './browser-session-cookie-restore'
import {
  isSessionCookieSnapshotAbsent,
  routeSnapshotPath,
  snapshotPath
} from './browser-session-cookie-snapshot-file'
import {
  admittedSessionCookieTracker,
  pendingSnapshotRemoval,
  queueSnapshotWrite,
  sessionCookieSnapshotPathFor,
  sessionCookieTrackers,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'

export type ClearCookiesDurablyOptions = {
  isAuthorized?: () => boolean
  filePath?: string
}

/** Clears every cookie in a jar, durably; throws when the saved cookies may still restore them. */
export async function clearBrowserCookieJar(target: Session, filePath?: string): Promise<void> {
  const { persisted } = await clearCookiesDurably(
    target,
    undefined,
    () => withCookieMutationLock(target, () => target.clearStorageData({ storages: ['cookies'] })),
    () => true,
    { filePath }
  )
  if (!persisted) {
    throw new Error('browser_cookie_clear_not_persisted')
  }
  void import('../sign-in-import/browser-sign-in-import-memory')
    .then(({ forgetSignInImportSession }) => forgetSignInImportSession(target))
    .catch(() => {})
}

export async function clearBrowserProfileCookieJar(
  target: Session,
  profile: { id: string; partition: string }
): Promise<void> {
  await import('../refresh/browser-cookie-import-record')
    .then(({ forgetCookieImportRecord }) => forgetCookieImportRecord(profile.partition))
    .catch(() => {})
  return clearBrowserCookieJar(target, snapshotPath(profile.id))
}

/** Clears a profile jar inside its import admission, so a refresh validated earlier cannot badge the cleared jar;
 *  false when `clearSource` found the profile changed. */
export async function clearBrowserProfileCookieJarWithSource(
  profile: { id: string; partition: string },
  clearSource: () => boolean | Promise<boolean>
): Promise<boolean> {
  const target = session.fromPartition(profile.partition)
  return withCookieImportSourceLock(target, async () => {
    if (!(await clearSource())) {
      return false
    }
    await clearBrowserProfileCookieJar(target, profile)
    return true
  })
}

/** A route jar's clear under the same admission; it keeps the route snapshot path, so it never removes a profile's. */
export async function clearRouteCookieJarWithSource(
  partition: string,
  clearSource: () => boolean | Promise<boolean>
): Promise<boolean> {
  const target = session.fromPartition(partition)
  return withCookieImportSourceLock(target, async () => {
    if (!(await clearSource())) {
      return false
    }
    await clearBrowserCookieJar(target, routeSnapshotPath(partition))
    return true
  })
}

/** For a clear already made in the live jar: see `clearCookiesDurably`. */
export async function persistBrowserCookieClear(
  target: Session,
  partial?: (cookie: CdpCookie) => boolean,
  options?: ClearCookiesDurablyOptions
): Promise<boolean> {
  return (
    await clearCookiesDurably(
      target,
      partial,
      async () => undefined,
      () => true,
      options
    )
  ).persisted
}

/**
 * Runs a cookie clear so what it removed leaves Chromium's store and the saved session cookies now,
 * not at their next commit up to 30 s later, so a crash before then can't sign pages back in.
 * `partial` picks what a partial clear removes; a full clear omits it.
 *
 * The jar's active tracker is admitted once and holds the same owner through restore wait,
 * `liveClear`, native flush, authorization check and snapshot commit. Without an active tracker,
 * `persisted` is true only after native flush succeeds, any pending removal settles, and the
 * snapshot file for this jar is confirmed absent on disk.
 */
export async function clearCookiesDurably<T>(
  target: Session,
  partial: ((cookie: CdpCookie) => boolean) | undefined,
  liveClear: () => Promise<T>,
  committable: (result: T) => boolean = () => true,
  options?: ClearCookiesDurablyOptions
): Promise<{ result: T; persisted: boolean }> {
  const tracker = admittedSessionCookieTracker(target)
  const isAuthorized = options?.isAuthorized ?? (() => true)
  if (!tracker) {
    const filePath = options?.filePath ?? sessionCookieSnapshotPathFor(target)
    const result = await liveClear()
    if (!committable(result) || !isAuthorized()) {
      return { result, persisted: false }
    }
    await target.cookies.flushStore()
    if (!isAuthorized() || !filePath) {
      return { result, persisted: false }
    }
    await pendingSnapshotRemoval(filePath)
    if (sessionCookieTrackers.has(filePath) || !isAuthorized()) {
      return { result, persisted: false }
    }
    return { result, persisted: await isSessionCookieSnapshotAbsent(filePath) }
  }
  const { result, persisted } = await queueSnapshotWrite(tracker, async () => {
    await tracker.restored
    const result = await liveClear()
    if (!committable(result) || !isAuthorized()) {
      return { result, persisted: false as const }
    }
    return { result, persisted: await commitClear(tracker, partial, isAuthorized) }
  })
  if (persisted !== 'retired') {
    return { result, persisted }
  }
  // Outside the queue: the retirement's removal is queued after this clear.
  const removed = (await tracker.retired) ?? false
  await pendingSnapshotRemoval(tracker.filePath)
  const confirmed =
    removed &&
    isAuthorized() &&
    (sessionCookieTrackers.has(tracker.filePath) ||
      (await isSessionCookieSnapshotAbsent(tracker.filePath)))
  return { result, persisted: confirmed }
}

async function commitClear(
  tracker: SessionCookieTracker,
  partial: ((cookie: CdpCookie) => boolean) | undefined,
  isAuthorized: () => boolean
): Promise<boolean | 'retired'> {
  await tracker.target.cookies.flushStore()
  if (!isAuthorized()) {
    return false
  }
  // Retired: only its removal of the file shows nothing saved brings the cookies back.
  if (tracker.retired) {
    return 'retired'
  }
  if (tracker.savedFile === 'unread' && partial) {
    return false
  }
  const cleared = partial ?? (() => true)
  const saved = [...tracker.saved.values()].flat()
  const kept = saved.filter((cookie) => !cleared(cookie))
  const nextAlternates = partial ? tracker.alternates : []
  const droppingAlternates = !partial && tracker.alternates.length > 0
  if (kept.length === saved.length && !droppingAlternates && tracker.savedFile === 'same') {
    return true
  }
  // A site may have set one of these again after the clear: the next save reads them back.
  for (const cookie of saved) {
    const key = cleared(cookie) ? cdpCookieScopeKey(cookie) : null
    if (key) {
      noteScopeChange(tracker.changedScopes, key, 'other')
    }
  }
  for (const [key, members] of tracker.unrestored) {
    const left = members.filter((cookie) => !cleared(cookie))
    if (left.length === 0) {
      tracker.unrestored.delete(key)
    } else {
      tracker.unrestored.set(key, left)
    }
  }
  // Changes went unrecorded while the file was unread: whether or not the removal lands, the
  // next save reads the whole jar.
  tracker.fullRead ||= tracker.savedFile === 'unread'
  tracker.captureFailures = 0
  try {
    await writeTrackedSnapshot(tracker, kept, nextAlternates)
  } catch (error) {
    // The file may still hold what was cleared; the next save (or quit) rewrites it without that.
    tracker.saved = groupByScope(kept, cdpCookieScopeKey)
    tracker.alternates = nextAlternates
    tracker.savedFile = 'stale'
    tracker.rewriteRetried = false
    scheduleSave(tracker)
    throw error
  }
  scheduleSave(tracker)
  return true
}
