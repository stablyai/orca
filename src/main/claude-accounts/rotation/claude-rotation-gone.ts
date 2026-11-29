import { hasRefreshToken, oauthOf, withOauth } from './claude-rotation-keychain'
import { nudgeRunningSessions } from './claude-rotation-login-meta'
import { ROTATION_TIMING } from './claude-rotation-policy'
import { folderGone, sideOf } from './claude-rotation-settle'
import type { RotationJournal } from './claude-rotation-state-files'
import {
  clearRotationJournal,
  journalBackups,
  refreshLock,
  type RotationSwapDeps
} from './claude-rotation-swap'

type Login = 'from' | 'to'

/**
 * The login the surviving folder's record names: its own from before the swap, or the one the
 * swap gave it. Null when either login is right for it, or nothing tells which one it is.
 */
function survivorWants(
  journal: RotationJournal,
  survivor: 'a' | 'b',
  deps: RotationSwapDeps
): Login | null {
  const own: Login = survivor === 'a' ? 'from' : 'to'
  const given: Login = survivor === 'a' ? 'to' : 'from'
  // The records only move once both writes landed.
  if (journal.step !== 'b_written') {
    return own
  }
  const ids = journal.identities
  if (!deps.records || !ids || ids.a === ids.b) {
    return null
  }
  const named = deps.records.identity(survivor === 'a' ? journal.a : journal.b)
  return named === ids[survivor] ? own : named === ids[survivor === 'a' ? 'b' : 'a'] ? given : null
}

/**
 * Ends a swap whose folder was removed with its account; nothing can go back into that folder.
 * The other folder may hold the removed account's login while its own is only in a backup, so
 * that backup goes back into it first. A third account signed in there stays. Null while both
 * folders are there; 'undecided' while the server cannot name the login the folder holds.
 */
export async function endSwapWithFolderGone(
  journal: RotationJournal,
  deps: RotationSwapDeps
): Promise<'folder_gone' | 'undecided' | 'busy' | null> {
  const goneA = await folderGone(journal.aFolder)
  const goneB = await folderGone(journal.bFolder)
  if (!goneA && !goneB) {
    return null
  }
  const backups = journalBackups(journal)
  if (goneA && goneB) {
    await clearRotationJournal(deps, backups)
    deps.files.log('folder_gone', { step: journal.step, survivor: null })
    return 'folder_gone'
  }
  const survivor = goneA ? 'b' : 'a'
  const folder = goneA ? journal.bFolder : journal.aFolder
  const want = survivorWants(journal, survivor, deps)
  const lock = await refreshLock(deps, folder)
  if (!(await lock.acquire(ROTATION_TIMING.lockWaitMs))) {
    return 'busy'
  }
  let restored = false
  try {
    if (want !== null) {
      const slot = await deps.slots.read(folder.service)
      const holds = await sideOf(oauthOf(slot), journal, deps)
      if (holds === null) {
        return 'undecided'
      }
      const backup = oauthOf(await deps.slots.read(want === 'from' ? backups.a : backups.b))
      const thirdAccount = holds === 'other' && hasRefreshToken(oauthOf(slot))
      if (holds !== want && !thirdAccount && hasRefreshToken(backup)) {
        if (!(await deps.slots.write(folder.service, withOauth(slot, backup)))) {
          return 'busy'
        }
        restored = true
      }
    }
    await clearRotationJournal(deps, backups)
  } catch {
    return 'busy'
  } finally {
    await lock.release()
  }
  if (restored) {
    await nudgeRunningSessions(folder)
  }
  deps.files.log('folder_gone', { step: journal.step, survivor, restored })
  return 'folder_gone'
}
