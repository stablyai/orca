import { endSwapWithFolderGone } from './claude-rotation-gone'
import { nudgeRunningSessions } from './claude-rotation-login-meta'
import { ROTATION_TIMING } from './claude-rotation-policy'
import { clearIfUnchanged, settleFolders } from './claude-rotation-settle'
import type { RotationJournal } from './claude-rotation-state-files'
import { metaPlaced, placeLoginMeta, type RotationSwapDeps } from './claude-rotation-swap'

export type RotationVerifyOutcome =
  | 'ok'
  | 'reverted'
  | 'details_missing'
  | 'needs_repair'
  | 'folder_gone'
  | 'waiting'

/**
 * After a swap, checks which account each folder holds. A session that wrote a login back over
 * either folder is settled first, so every account stays in one of them. The journal and its
 * backups stay until the account details match and both folders still hold what was checked.
 * When a folder holds no login or a third account, they stay until it holds one of the two again,
 * and so they do past the give-up time while the server cannot name a login either folder holds.
 * The one exception: past the give-up time, a backup that is already gone ends the journal with
 * the folders settled and the account details as they are, since nothing is left to place them
 * from. That returns 'details_missing' instead of 'ok' or 'reverted', so the user can be told,
 * as it does when a folder was removed and the other one's backup was gone.
 */
export async function verifySwap(
  deps: RotationSwapDeps,
  force = false
): Promise<{ outcome: RotationVerifyOutcome; journal: RotationJournal } | null> {
  const journal = await deps.files.loadJournal()
  if (!journal || journal.step !== 'b_written') {
    return null
  }
  const age = deps.now() - journal.at
  if (age < ROTATION_TIMING.verifyAfterMs && !force) {
    return null
  }
  const waiting = { outcome: 'waiting', journal } as const
  const logged = (outcome: RotationVerifyOutcome) => {
    deps.files.log('verify', { result: outcome, folder: journal.a, meta: journal.meta })
    return { outcome, journal }
  }
  // Only the user can fix the folders, so the notice goes out once and the backups stay.
  const repair = async () => {
    if (journal.needsRepair) {
      return waiting
    }
    journal.needsRepair = true
    await deps.files.saveJournal(journal)
    return logged('needs_repair')
  }
  const gaveUp = age > ROTATION_TIMING.verifyGiveUpMs

  const gone = await endSwapWithFolderGone(journal, deps)
  if (gone === 'folder_gone' || gone === 'details_missing') {
    return logged(gone)
  }
  if (gone) {
    return gone === 'undecided' && gaveUp ? repair() : waiting
  }
  const settled = await settleFolders(journal, deps)
  // A folder removed since the look above is ended on the next pass.
  if (settled.kind === 'busy' || settled.kind === 'gone') {
    return waiting
  }
  if (settled.kind === 'unexpected') {
    // A login may be left only in its backup, and filling the folder would overwrite whatever it
    // holds, so the journal stays and keeps switching paused until both folders are back.
    return repair()
  }
  if (settled.kind === 'unknown') {
    // Either folder may hold the other's account while its own is only in a backup, so giving
    // up keeps the backups too. A login the server can name again settles the folders.
    return gaveUp ? repair() : waiting
  }
  if (settled.wrote) {
    await nudgeRunningSessions(journal.aFolder, journal.bFolder)
  }
  // Placing is idempotent, so a pass after the folders changed places the details again.
  journal.meta = await placeLoginMeta(journal, settled.arrangement, deps)
  // Details left unplaced would go with their backups, so they are retried until they land;
  // past the give-up time, backups already gone end the journal.
  if (!metaPlaced(journal.meta) && (journal.meta !== 'backup_missing' || !gaveUp)) {
    await deps.files.saveJournal(journal)
    return waiting
  }
  // A session may have written a login back while the details were placed.
  if (!(await clearIfUnchanged(journal, settled.hashes, deps))) {
    return waiting
  }
  if (journal.meta === 'backup_missing') {
    return logged('details_missing')
  }
  return logged(settled.arrangement === 'swapped' ? 'ok' : 'reverted')
}
