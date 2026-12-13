// On a keyring host agy picks its legacy or unified keyring item by `~/.gemini/antigravity-unified-session`,
// a file outside every watched store. Moving it switches agy's login with no token file touched, so
// it is watched on its own; the slot it selects is tracked apart from the store snapshots.

import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { AgyFlagSlotLogin, AgyLoginStoreSnapshot } from './agy-login-store-snapshot'
import { antigravitySignInReleased } from './antigravity-chat-sign-in'
import { antigravityUsesFileStoreAsync } from './native-file-credentials'
import { readAntigravityLinuxCredential } from './native-linux-credentials'
import {
  readAntigravityWindowsCredential,
  windowsCredentialTargetForSlot
} from './native-windows-credentials'
import {
  ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE,
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot
} from './native-credential-slot'

let watcher: FSWatcher | null = null
let home = ''
let seenSlot: AntigravityActiveSlot | undefined
// The slot the flag moved to whose keyring item holds a login or couldn't be read; its token file
// isn't agy's login.
let keyringSlot: AntigravityActiveSlot | undefined
let deferredSignIn: Promise<void> | null = null
let notify = (): void => {}
// Moves on release, so an attach still deciding then never starts a watch nobody follows.
let generation = 0

const activeSlot = () => resolveActiveAntigravitySlot({ userHome: home, keyringBypassed: false })

/** Calls `onChange` when the desktop flag comes or goes; nothing on a host agy keeps off the
 *  keyring, whose flag sits among its watched token files. */
export async function attachAgyUnifiedFlagWatch(
  userHome: string,
  onChange: () => void
): Promise<void> {
  const at = generation
  const watching = () => watcher !== null || at !== generation
  const bypassed = () => antigravityUsesFileStoreAsync(process.env)
  if (watching() || !userHome || (await bypassed()) || watching()) {
    return
  }
  let attached: FSWatcher
  try {
    attached = watch(join(userHome, '.gemini'), { persistent: false }, (_event, name) => {
      if (!name || name.toString() === ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE) {
        onChange()
      }
    })
  } catch {
    // No ~/.gemini yet: agy's first login shows on a sign-in's own re-read, Refresh or reopen.
    return
  }
  attached.on('error', () => {
    if (watcher === attached) {
      releaseAgyUnifiedFlagWatch()
    }
  })
  watcher = attached
  notify = onChange
  home = userHome
  const slot = await activeSlot()
  if (watcher === attached && seenSlot === undefined) {
    seenSlot = slot
    if (keyringSlot !== undefined && keyringSlot !== slot) {
      keyringSlot = undefined
    }
  }
}

/** A token file in the slot whose keyring item holds a login or couldn't be read, or its absence
 *  in that slot, counts as unreadable, since agy uses it only when that item is empty; the keyring
 *  isn't asked again until the flag moves. */
export function maskAgyKeyringSlotFile(
  snapshot: AgyLoginStoreSnapshot | undefined
): AgyLoginStoreSnapshot | undefined {
  const masked =
    keyringSlot !== undefined &&
    (snapshot?.slot !== undefined
      ? snapshot.slot === keyringSlot
      : snapshot?.contents === 'none' || snapshot?.contents.startsWith(`${keyringSlot}:`))
  return masked
    ? { contents: 'unreadable', grantId: null, readable: false, uncertain: false }
    : snapshot
}

/** Asks the Linux keyring or Credential Manager once, without a prompt, what `slot` holds; agy's
 *  token file counts only when its keyring item is empty. A macOS keychain move shows on disk. */
async function confirmSlotLogin(
  slot: AntigravityActiveSlot,
  effective: AgyLoginStoreSnapshot | undefined,
  signal?: AbortSignal
): Promise<AgyFlagSlotLogin> {
  if (process.platform === 'darwin') {
    return 'disk'
  }
  if (slot === 'unreadable') {
    return 'unreadable'
  }
  const native = await (
    process.platform === 'win32'
      ? readAntigravityWindowsCredential(windowsCredentialTargetForSlot(slot).target)
      : readAntigravityLinuxCredential({ slot, signal })
  ).then(
    (credential) => credential !== null,
    () => undefined
  )
  if (native === undefined) {
    return 'unreadable'
  }
  if (native) {
    return 'present'
  }
  // An unreadable file (mid-write, say) is left unmasked, so its next write still counts.
  return effective?.readable && !effective.grantId ? 'absent' : 'disk'
}

/** Reads what agy's login became, given the stores read after this call, if the flag moved it to
 *  another slot since last read. A move while an in-app sign-in holds agy's login is `deferred`:
 *  that sign-in reconciles it, and it is read again once the sign-in lets go, so one that failed or
 *  was cancelled still reports it. */
export async function readAgyUnifiedFlagChange(): Promise<
  | 'deferred'
  | ((
      effective: AgyLoginStoreSnapshot | undefined,
      signal?: AbortSignal
    ) => Promise<AgyFlagSlotLogin>)
  | undefined
> {
  if (!watcher || seenSlot === undefined) {
    return undefined
  }
  const at = watcher
  const next = await activeSlot()
  if (watcher !== at || next === seenSlot) {
    return undefined
  }
  const signIn = antigravitySignInReleased()
  if (signIn) {
    if (deferredSignIn !== signIn) {
      deferredSignIn = signIn
      const recheck = (): void => {
        if (deferredSignIn === signIn) {
          deferredSignIn = null
        }
        if (watcher === at) {
          notify()
        }
      }
      void signIn.then(recheck, recheck)
    }
    return 'deferred'
  }
  seenSlot = next
  keyringSlot = undefined
  return async (effective, signal) => {
    const login = await confirmSlotLogin(next, effective, signal)
    if ((login === 'unreadable' || login === 'present') && watcher === at && seenSlot === next) {
      keyringSlot = next
    }
    return login
  }
}

/** Records the slot an in-app sign-in left agy on and restores keyring masking so a stale
 *  fallback file behind the new native login is not taken as the baseline. */
export async function syncAgyUnifiedFlagSlot(): Promise<void> {
  keyringSlot = undefined
  const at = watcher
  if (!at) {
    return
  }
  const slot = await activeSlot()
  if (watcher !== at) {
    return
  }
  seenSlot = slot
  const login = await confirmSlotLogin(slot, undefined)
  if ((login === 'unreadable' || login === 'present') && watcher === at && seenSlot === slot) {
    keyringSlot = slot
  }
}

export function releaseAgyUnifiedFlagWatch(): void {
  generation += 1
  watcher?.close()
  watcher = null
  notify = () => {}
  seenSlot = undefined
  deferredSignIn = null
}

/** Test-only reset for process-local keyring masking state across isolated test cases. */
export function resetAgyUnifiedFlagWatchForTesting(): void {
  releaseAgyUnifiedFlagWatch()
  keyringSlot = undefined
}
