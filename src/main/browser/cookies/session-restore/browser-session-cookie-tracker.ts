import type { Cookie, Session } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import type { OpenSnapshotSlot, SnapshotSlot } from './browser-session-cookie-snapshot-slot'
import type { SessionCookieSnapshotUnreadReason } from './browser-session-cookie-snapshot-file'
import {
  liveCookieScopeKey,
  liveCookieSignature,
  noteScopeChange,
  valueScopeChange,
  type ScopeChange
} from './browser-session-cookie-scopes'

export type PendingCookieOverwrite = {
  key: string
  signature: string
}

export type SessionCookieTracker = {
  target: Session
  filePath: string
  /** What the file holds now, by scope; for 'stale', what it should hold. */
  saved: Map<string, CdpCookie[]>
  /** Sealed blobs from other OS keychains preserved across saves so switching keychains restores them. */
  alternates: SnapshotSlot[]
  source: OpenSnapshotSlot | null
  /**
   * 'same': the file holds `saved`. 'stale': a clear's write failed, so it may still hold cookies
   * `saved` dropped, and the next save must rewrite it. 'unread': launch could not read it, so
   * `saved` is empty and says nothing of what it holds. Its bytes may read on a later launch, so
   * this launch writes over it only for a full clear (or removes it with the profile).
   */
  savedFile: 'same' | 'stale' | 'unread'
  /** Typed cause when `savedFile === 'unread'` so the UI can offer targeted recovery. */
  unreadReason: SessionCookieSnapshotUnreadReason | null
  recovery?: { id: string; generation: number; outcome: 'invalid_rows' | 'incomplete' }
  /** Set once the one timer retry of a failed clear's rewrite has run: later saves write only real changes. */
  rewriteRetried: boolean
  /** Consecutive autonomous capture failures without a new cookie event. */
  captureFailures: number
  /** Set until the file has been read: a save before then would compare against nothing. */
  reading: boolean
  /** Set when quit aborted a launch restore before its cookies were written into the live jar. */
  restoreAborted: boolean
  /**
   * Saved cookies launch could not put back in the jar, by scope. A scope can hold several
   * partitioned twins, so each is kept as saved until an authorized CDP read shows that one live.
   */
  unrestored: Map<string, CdpCookie[]>
  /**
   * Set when changes went unrecorded (a clear of a file launch couldn't read) or an import just
   * wrote to the jar: the next save reads the whole jar.
   */
  fullRead: boolean
  /** Scopes whose cookies changed since `saved` was read. */
  changedScopes: Map<string, ScopeChange>
  /** Set while a save reads: scopes that changed meanwhile, which the read may have missed. */
  changedDuringSave: Map<string, ScopeChange> | null
  /**
   * Preceding `(removed: true, cause: 'overwrite')` session cookie awaiting its paired insert event
   * so `inserted-no-change-overwrite` stays a no-op while real overwrites record the replaced signature.
   */
  pendingOverwrite: PendingCookieOverwrite | null
  /** Set once quit has finished reading the live jar for this tracker, so late events stop recording. */
  quitFlushed: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** Settles once the launch restore put the file's cookies back; a clear before then would be undone. */
  restored: Promise<void> | null
  /** Set once the jar was retired: true when that retirement removed the file. */
  retired: Promise<boolean> | null
  /** The snapshot writes (saves and clears) queued for the file, if any. */
  saving: Promise<void> | null
  onChanged: (event: Electron.Event, cookie: Cookie, cause: string, removed: boolean) => void
}

// Why keyed by file path: the same browser profile id ('default') exists in every Orca profile.
export const sessionCookieTrackers = new Map<string, SessionCookieTracker>()
const activeTrackersBySession = new WeakMap<Session, SessionCookieTracker>()
const snapshotPathBySession = new WeakMap<Session, string>()
// Only in-flight removals are retained; entries clear as soon as they settle.
const pendingRemovals = new Map<string, Promise<void>>()

/** Commits an unpaired overwrite event as a real change; returns true when one was pending. */
export function commitPendingOverwrite(tracker: SessionCookieTracker): boolean {
  const pending = tracker.pendingOverwrite
  if (!pending) {
    return false
  }
  tracker.pendingOverwrite = null
  const change: ScopeChange = tracker.unrestored.has(pending.key)
    ? 'other'
    : valueScopeChange([pending.signature])
  noteScopeChange(tracker.changedScopes, pending.key, change)
  if (tracker.changedDuringSave) {
    noteScopeChange(tracker.changedDuringSave, pending.key, change)
  }
  tracker.captureFailures = 0
  return true
}

export function createSessionCookieTracker(
  filePath: string,
  target: Session,
  isQuitting: () => boolean,
  onChangeRecorded: (tracker: SessionCookieTracker) => void
): SessionCookieTracker {
  const existing = sessionCookieTrackers.get(filePath)
  if (existing) {
    return existing
  }
  const tracker: SessionCookieTracker = {
    target,
    filePath,
    saved: new Map(),
    alternates: [],
    source: null,
    savedFile: 'same',
    unreadReason: null,
    rewriteRetried: false,
    captureFailures: 0,
    reading: false,
    restoreAborted: false,
    unrestored: new Map(),
    fullRead: false,
    changedScopes: new Map(),
    changedDuringSave: null,
    pendingOverwrite: null,
    quitFlushed: false,
    timer: null,
    // Writes start after a retirement still removing the file.
    saving: pendingSnapshotRemoval(filePath) ?? null,
    retired: null,
    restored: null,
    onChanged: (_event, cookie, cause, removed) => {
      // An unread file takes no saves, so its changes would only pile up; stop once quit flushed.
      if (tracker.quitFlushed || tracker.savedFile === 'unread') {
        tracker.pendingOverwrite = null
        return
      }
      const key = liveCookieScopeKey(cookie)
      const pending = tracker.pendingOverwrite
      if (
        pending &&
        !removed &&
        cause === 'inserted-no-change-overwrite' &&
        cookie.session === true &&
        key === pending.key &&
        liveCookieSignature(cookie) === pending.signature
      ) {
        // Confirmed no-op overwrite: neither value nor protections changed.
        tracker.pendingOverwrite = null
        return
      }
      const committedPending = pending ? commitPendingOverwrite(tracker) : false
      if (removed && cause === 'overwrite') {
        // Chromium pairs every overwrite removal with the immediately following insert event.
        if (cookie.session === true && key) {
          tracker.pendingOverwrite = { key, signature: liveCookieSignature(cookie) }
        }
        if (committedPending && !isQuitting()) {
          onChangeRecorded(tracker)
        }
        return
      }
      // A saved cookie replaced by an expiring one must leave the file too.
      if (
        cause === 'inserted-no-change-overwrite' ||
        !key ||
        (!cookie.session && (tracker.saved.size === 0 || !tracker.saved.has(key)))
      ) {
        if (committedPending && !isQuitting()) {
          onChangeRecorded(tracker)
        }
        return
      }
      // Even an insert matching the file counts: it may be a partitioned twin, which this event can't
      // show. A removal or an expiring cookie can hide a partition change, so only CDP can tell.
      // In a scope launch couldn't restore, the jar may hold another cookie: only CDP can tell.
      const unrestored = tracker.unrestored.has(key)
      const change: ScopeChange =
        unrestored || removed || !cookie.session ? 'other' : valueScopeChange()
      noteScopeChange(tracker.changedScopes, key, change)
      if (tracker.changedDuringSave) {
        noteScopeChange(tracker.changedDuringSave, key, change)
      }
      tracker.captureFailures = 0
      if (!isQuitting()) {
        onChangeRecorded(tracker)
      }
    }
  }
  sessionCookieTrackers.set(filePath, tracker)
  activeTrackersBySession.set(target, tracker)
  snapshotPathBySession.set(target, filePath)
  target.cookies.on('changed', tracker.onChanged)
  return tracker
}

/** Snapshot file path last associated with `target` (weakly held so retired sessions can GC). */
export function sessionCookieSnapshotPathFor(target: Session): string | undefined {
  return snapshotPathBySession.get(target)
}

export function stopTrackingSessionCookies(filePath: string): void {
  const tracker = sessionCookieTrackers.get(filePath)
  if (tracker) {
    cancelPendingSave(tracker)
    tracker.pendingOverwrite = null
    tracker.target.cookies.off('changed', tracker.onChanged)
    sessionCookieTrackers.delete(filePath)
    if (activeTrackersBySession.get(tracker.target) === tracker) {
      activeTrackersBySession.delete(tracker.target)
    }
  }
}

/**
 * For a profile or route jar being retired: stops tracking it, then removes its file after the
 * writes already queued for it, so none lands after the removal. A later tracker for the same file
 * reads and writes only once the removal has finished.
 */
export function retireSessionCookieSnapshot(
  filePath: string,
  remove: (filePath: string) => Promise<void>
): Promise<void> {
  const tracker = sessionCookieTrackers.get(filePath)
  stopTrackingSessionCookies(filePath)
  const before = Promise.all([tracker?.saving, pendingRemovals.get(filePath)])
  const removal = before.then(() => remove(filePath))
  const settled = removal.then(
    () => {},
    () => {}
  )
  pendingRemovals.set(filePath, settled)
  void settled.then(() => {
    if (pendingRemovals.get(filePath) === settled) {
      pendingRemovals.delete(filePath)
    }
  })
  if (tracker) {
    tracker.saved = new Map()
    tracker.alternates = []
    tracker.source = null
    tracker.unrestored = new Map()
    tracker.retired = removal.then(
      () => true,
      () => false
    )
  }
  return removal
}

/** The active tracker a clear on this jar admits to, if any. */
export function admittedSessionCookieTracker(target: Session): SessionCookieTracker | undefined {
  return activeTrackersBySession.get(target)
}

/** Settles once a retirement's removal of this file has finished, if one is running. */
export function pendingSnapshotRemoval(filePath: string): Promise<void> | undefined {
  return pendingRemovals.get(filePath)
}

/** Every retirement removal still running. */
export function pendingSnapshotRemovals(): Promise<void>[] {
  return [...pendingRemovals.values()]
}

export function cancelPendingSave(tracker: SessionCookieTracker): void {
  if (tracker.timer) {
    clearTimeout(tracker.timer)
    tracker.timer = null
  }
}

/** Runs a snapshot write after those already queued, so an older one can't land last. */
export function queueSnapshotWrite<T>(
  tracker: SessionCookieTracker,
  write: () => Promise<T>
): Promise<T> {
  const run = (tracker.saving ?? Promise.resolve()).then(write)
  const settled: Promise<void> = run
    .catch(() => {})
    .then(() => {
      if (tracker.saving === settled) {
        tracker.saving = null
      }
    })
  tracker.saving = settled
  return run
}
