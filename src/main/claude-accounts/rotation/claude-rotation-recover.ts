import { hasRefreshToken, oauthOf, tokenHash, withOauth } from './claude-rotation-keychain'
import { nudgeRunningSessions } from './claude-rotation-login-meta'
import { ROTATION_TIMING } from './claude-rotation-policy'
import type { RotationJournal } from './claude-rotation-state-files'
import {
  clearRotationJournal,
  journalBackups,
  placeLoginMeta,
  refreshLock,
  type RotationSwapDeps
} from './claude-rotation-swap'
import { endSwapWithFolderGone } from './claude-rotation-gone'
import { sideOf } from './claude-rotation-settle'

/** Whether the first write of a cut-off swap landed in `a`, by the side of the login it holds. */
const LANDED = { from: 'no', to: 'yes', other: 'other' } as const

/** With the second write landed in `b`, the outcome by the side of the login `a` holds. */
const BOTH_LANDED = {
  // A session in `a` wrote its own login back, so both folders hold it.
  from: 'written_back',
  to: 'already_finished',
  other: 'needs_repair'
} as const

/** Decides a cut-off swap under the locks; the outcomes that end it clear the journal. */
async function settle(journal: RotationJournal, deps: RotationSwapDeps): Promise<string> {
  const a = journal.aFolder
  const b = journal.bFolder
  const slotA = await deps.slots.read(a.service)
  const slotB = await deps.slots.read(b.service)
  const oauthB = oauthOf(slotB)
  const hashB = tokenHash(oauthB.refreshToken)
  const end = async (outcome: string): Promise<string> => {
    await clearRotationJournal(deps, journalBackups(journal))
    deps.files.log('recover', { result: outcome })
    return outcome
  }
  if (!slotA) {
    // A deleted item is a folder without a login, not a removed folder (that ended the journal
    // before the locks): the login of `a` may be only in its backup, so it waits for repair.
    return 'needs_repair'
  }
  if (hashB === journal.aOldRefresh) {
    // That proves the second write landed in `b`, not what `a` holds now: signed in to a third
    // account since, its details must not be overwritten with those of `b`.
    const inA = await sideOf(oauthOf(slotA), journal, deps)
    return inA === null ? 'undecided' : BOTH_LANDED[inA]
  }
  // Changed to neither old login: a Claude session in `a` refreshed whichever login it held.
  const inA = await sideOf(oauthOf(slotA), journal, deps)
  const landed = inA === null ? 'unknown' : LANDED[inA]
  if (landed === 'unknown') {
    return 'undecided'
  }
  if (landed === 'other') {
    return 'needs_repair'
  }
  const bChanged = hashB !== journal.bOldRefresh
  if (landed === 'no') {
    // A session in `a` can write its login back after both writes landed. `b` then holds the
    // login of `a`, and the only copy of its own is the backup, so the post-swap check settles it.
    const inB = bChanged ? await sideOf(oauthB, journal, deps) : 'to'
    if (inB === 'from') {
      return 'written_back'
    }
    // No login or a third account in `b` may leave its own login only in the backup.
    return inB === null ? 'undecided' : inB === 'other' ? 'needs_repair' : end('nothing_written')
  }
  const saved = oauthOf(await deps.slots.read(journalBackups(journal).a))
  if (!hasRefreshToken(saved)) {
    return 'backup_missing'
  }
  if (bChanged && hasRefreshToken(oauthB)) {
    // `b` changed since: it refreshed the login the second write gave it, or its own.
    const inB = await sideOf(oauthB, journal, deps)
    if (inB !== 'to') {
      return inB === 'from' ? 'already_finished' : inB === null ? 'undecided' : 'needs_repair'
    }
    // `b` refreshed its own login, so the copy in `a` is spent: give `a` its login back.
    if (!(await deps.slots.write(a.service, withOauth(slotA, saved)))) {
      return 'cancel_failed'
    }
    await nudgeRunningSessions(a)
    return end('cancelled')
  }
  if (!(await deps.slots.write(b.service, withOauth(slotB, saved)))) {
    return 'second_write_failed'
  }
  return 'finished'
}

/**
 * Finishes or cancels a swap cut off between its writes, so no login is dropped:
 * - `b` holds the old login of `a`, or the server names its account as `a`'s, and `a` holds the
 *   login of `b`: both writes landed.
 * - `a` and `b` still hold their own logins: nothing was written.
 * - Both folders hold the login of `a`, which a session in `a` wrote back: the post-swap
 *   check settles which folder takes the backup of `b`, and only then places the details.
 * - `a` holds the login of `b`, and `b` still holds it too or holds none: finish.
 * - `a` holds the login of `b`, but `b` refreshed it since: the copy in `a` is spent, so cancel.
 * - Anything the server cannot settle keeps the journal and its backups, and past the time the
 *   post-swap check gives up, it is reported as needing repair.
 * - No login or a third account where one of the two should be also keeps them, and returns
 *   'needs_repair' the first time so the user can be told; switching waits until it is fixed.
 * Null when no swap is pending.
 */
export async function recoverInterruptedSwap(deps: RotationSwapDeps): Promise<string | null> {
  const result = await recover(deps)
  if (result) {
    deps.files.log('recover_cycle', { result })
  }
  return result
}

async function recover(deps: RotationSwapDeps): Promise<string | null> {
  const journal = await deps.files.loadJournal()
  if (!journal || (journal.step !== 'begin' && journal.step !== 'a_written')) {
    return null
  }
  const a = journal.aFolder
  const b = journal.bFolder
  // Only the user can fix the folders, so the notice goes out once and the backups stay.
  const repair = async (): Promise<string> => {
    if (journal.needsRepair) {
      return 'repair_waiting'
    }
    journal.needsRepair = true
    await deps.files.saveJournal(journal)
    return 'needs_repair'
  }
  // A login the server cannot name may stay that way (its access token expires with no session to
  // refresh it), so past the time the post-swap check gives up, the user is told as for a repair.
  const gaveUp = deps.now() - journal.at > ROTATION_TIMING.verifyGiveUpMs
  // A folder removed with its account cannot be locked, and nothing can go back into it.
  const gone = await endSwapWithFolderGone(journal, deps)
  if (gone) {
    if (gone === 'undecided' && gaveUp) {
      return repair()
    }
    return gone === 'busy' ? 'refresh_in_progress' : gone
  }
  const lock = await refreshLock(deps, a, b)
  if (!(await lock.acquire(ROTATION_TIMING.lockWaitMs))) {
    return 'refresh_in_progress'
  }
  let result: string
  try {
    result = await settle(journal, deps)
    if (result === 'needs_repair' || (result === 'undecided' && gaveUp)) {
      return await repair()
    }
    if (result !== 'finished' && result !== 'already_finished' && result !== 'written_back') {
      return result
    }
    journal.step = 'b_written'
    // Settled now, so a later problem is new and gets its own notice.
    delete journal.needsRepair
    await deps.files.saveJournal(journal)
  } catch {
    return 'keychain_unavailable'
  } finally {
    await lock.release()
  }
  // Both folders holding the login of `a` can still end either way, so the post-swap check, which
  // settles them, places the details once it knows.
  if (journal.meta === undefined && result !== 'written_back') {
    journal.meta = await placeLoginMeta(journal, 'swapped', deps)
    await deps.files.saveJournal(journal)
  }
  await nudgeRunningSessions(a, b)
  deps.files.log('recover', { result })
  return result
}
