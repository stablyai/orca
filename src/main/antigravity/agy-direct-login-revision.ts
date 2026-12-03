// Tracks host `agy` login changes outside Orca's saved-account selection (external terminal
// account switches and in-app `agy acp --login` completions), so usage-limited Antigravity chats
// running on `agy`'s own login release stale quota holds and restart idle `agy acp` processes.
//
// Each Orca boot mints a fresh nonce (`bootId`) embedded in direct-login billing IDs so a restart
// never mistakes a persisted cut from a prior boot for a moved account and never collides with
// prior-boot IDs on subsequent switches.

import { randomBytes } from 'node:crypto'

export type DirectLoginChangeOptions = {
  /** True when the caller already stopped idle `agy acp` processes (e.g. in-app sign-in). */
  skipIdleRestart?: boolean
}

export type ObserveDirectLoginGrantOptions = DirectLoginChangeOptions & {
  /** True for an explicit in-app sign-in completion: always record a transition once even when the
   *  watched store attribute did not change (e.g. macOS Keychain `-U` in-place update preserving
   *  `cdat`), while updating `verifiedGrantId` so any following watcher read is a no-op. */
  force?: boolean
}

type DirectLoginListener = (options: DirectLoginChangeOptions) => void

let bootId = randomBytes(4).toString('hex')
let directLoginRevision = 0
// Most recent verified effective-store grant ID seen in this process:
// `undefined` = never observed yet, `null` = observed signed out, `string` = signed-in grant ID.
let verifiedGrantId: string | null | undefined
const listeners = new Set<DirectLoginListener>()

/** Per-process nonce identifying direct-login IDs created in this Orca boot. */
export function agyDirectLoginBootId(): string {
  return bootId
}

/** Monotonic count of host `agy` login changes observed outside Orca's saved-account selection. */
export function agyDirectLoginRevision(): number {
  return directLoginRevision
}

/** Last verified effective-store grant ID observed in this process (`undefined` before first read). */
export function agyVerifiedDirectLoginGrantId(): string | null | undefined {
  return verifiedGrantId
}

/** Records a new host `agy` login and notifies usage-limit and idle-session subscribers. */
export function noteAgyDirectLoginChanged(options: DirectLoginChangeOptions = {}): void {
  directLoginRevision += 1
  for (const listener of listeners) {
    listener(options)
  }
}

/** Idempotently reconciles an effective-store grant ID against the last verified baseline.
 *  - First observation seeds the baseline without bumping (so switches while Orca is closed are
 *    not tracked across restarts, and restarts never spuriously release persisted holds).
 *  - Logout (`null`) records signed-out without releasing holds; a later login bumps once
 *    (including re-login to the same account, since `cdat` or `refresh_token` rotates).
 *  - Identical grant ID is a no-op unless `force: true` (explicit in-app sign-in), preventing
 *    double bumps between in-app sign-in and subsequent watcher callbacks.
 *  - A new non-null grant ID differing from a previously observed baseline bumps once.
 *  Returns true when a direct-login transition was recorded. */
export function observeAgyDirectLoginGrant(
  grantId: string | null,
  options: ObserveDirectLoginGrantOptions = {},
  beforeNotify?: () => void
): boolean {
  const { force, skipIdleRestart } = options
  if (force) {
    verifiedGrantId = grantId
    beforeNotify?.()
    noteAgyDirectLoginChanged(skipIdleRestart ? { skipIdleRestart } : {})
    return true
  }
  if (verifiedGrantId === undefined) {
    verifiedGrantId = grantId
    return false
  }
  if (grantId === null) {
    verifiedGrantId = null
    return false
  }
  if (verifiedGrantId === grantId) {
    return false
  }
  verifiedGrantId = grantId
  beforeNotify?.()
  noteAgyDirectLoginChanged(skipIdleRestart ? { skipIdleRestart } : {})
  return true
}

/** Subscribes to direct host `agy` login changes; returns the unsubscribe callback. */
export function onAgyDirectLoginChanged(listener: DirectLoginListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Test-only reset (optionally simulating a new Orca boot with a fresh nonce). */
export function resetAgyDirectLoginRevisionForTesting(nextBootId?: string): void {
  bootId = nextBootId ?? randomBytes(4).toString('hex')
  directLoginRevision = 0
  verifiedGrantId = undefined
  listeners.clear()
}
