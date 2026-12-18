// On a keyring host agy picks its legacy or unified keyring item by `~/.gemini/antigravity-unified-session`,
// a file outside every watched store. Moving it switches agy's login with no token file touched, so
// it is watched on its own; the slot it selects is tracked apart from the store snapshots.

import { join } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../filesystem/directory-entry-watch'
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

let watcher: DirectoryEntryWatch | null = null
let home = ''
let seenSlot: AntigravityActiveSlot | undefined
// The slot the flag moved to whose keyring item holds a login or couldn't be read; its token file
// isn't agy's login.
let keyringSlot: AntigravityActiveSlot | undefined
let deferredSignIn: Promise<void> | null = null
// The flag's watch failed since it was last attached, so a move may have gone unseen.
let lost = false
let notify = (): void => {}
// Moves on release, so an attach still deciding then never starts a watch nobody follows.
let generation = 0
// Moves on every slot-check start, in-app sync, or release so stale watcher checks never publish.
let slotEpoch = 0
// Moves on slot-check start, in-app sync, or test reset (not release, as keyringSlot persists).
let maskEpoch = 0

export const agyUnifiedSlotEpoch = (): number => slotEpoch
export const agyUnifiedFlagLost = (): boolean => lost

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
  // No ~/.gemini yet fails the watch: agy's first login shows on a sign-in's own re-read, Refresh or reopen.
  let live = false
  lost = false
  const attached = watchDirectoryEntries(
    join(userHome, '.gemini'),
    [ANTIGRAVITY_DESKTOP_UNIFIED_SESSION_FILE],
    onChange,
    () => {
      if (watcher === attached) {
        lost = true
        releaseAgyUnifiedFlagWatch()
        // A watch lost once live may have missed a move: the stores are read again.
        if (live) {
          onChange()
        }
      }
    }
  )
  watcher = attached
  notify = onChange
  home = userHome
  await attached.ready
  live = true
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

export type AgyUnifiedSlotMove = {
  epoch: number
  confirm: (
    effective: AgyLoginStoreSnapshot | undefined,
    signal?: AbortSignal
  ) => Promise<AgyFlagSlotLogin | undefined>
}

/** Reads what agy's login became, given the stores read after this call, if the flag moved it to
 *  another slot since last read. A move while an in-app sign-in holds agy's login is `deferred`:
 *  that sign-in reconciles it, and it is read again once the sign-in lets go, so one that failed or
 *  was cancelled still reports it. */
export async function readAgyUnifiedFlagChange(): Promise<
  'deferred' | AgyUnifiedSlotMove | undefined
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
  const checkEpoch = ++slotEpoch
  maskEpoch += 1
  seenSlot = next
  keyringSlot = undefined
  return {
    epoch: checkEpoch,
    confirm: async (effective, signal) => {
      if (watcher !== at || slotEpoch !== checkEpoch || seenSlot !== next) {
        return undefined
      }
      const login = await confirmSlotLogin(next, effective, signal)
      if (watcher !== at || slotEpoch !== checkEpoch || seenSlot !== next) {
        return undefined
      }
      if (login === 'unreadable' || login === 'present') {
        keyringSlot = next
      }
      return login
    }
  }
}

/** Records the slot an in-app sign-in left agy on and restores keyring masking so a stale
 *  fallback file behind the new native login is not taken as the baseline, even if no watcher is
 *  currently attached. */
export async function syncAgyUnifiedFlagSlot(userHome?: string): Promise<void> {
  slotEpoch += 1
  const checkMaskEpoch = ++maskEpoch
  keyringSlot = undefined
  const at = watcher
  const targetHome = at ? home : (userHome ?? '')
  if (!targetHome) {
    return
  }
  const slot = await resolveActiveAntigravitySlot({ userHome: targetHome, keyringBypassed: false })
  if (maskEpoch !== checkMaskEpoch) {
    return
  }
  if (at !== null && watcher === at) {
    seenSlot = slot
  }
  if (await antigravityUsesFileStoreAsync(process.env)) {
    return
  }
  if (maskEpoch !== checkMaskEpoch) {
    return
  }
  const login = await confirmSlotLogin(slot, undefined)
  if (
    (login === 'unreadable' || login === 'present') &&
    maskEpoch === checkMaskEpoch &&
    (watcher === null || seenSlot === undefined || seenSlot === slot)
  ) {
    keyringSlot = slot
  }
}

export function releaseAgyUnifiedFlagWatch(): void {
  generation += 1
  slotEpoch += 1
  watcher?.close()
  watcher = null
  notify = () => {}
  seenSlot = undefined
  deferredSignIn = null
}

/** Test-only reset for process-local keyring masking state across isolated test cases. */
export function resetAgyUnifiedFlagWatchForTesting(): void {
  releaseAgyUnifiedFlagWatch()
  maskEpoch += 1
  keyringSlot = undefined
}
