import {
  hasRefreshToken,
  oauthOf,
  ROTATION_JOURNAL_SERVICE_A,
  ROTATION_JOURNAL_SERVICE_B,
  rotationBackupServices,
  tokenHash,
  withOauth,
  type ClaudeKeychainSlot,
  type RotationBackupServices,
  type RotationSlotStore
} from './claude-rotation-keychain'
import { claudeRefreshLockPaths, RotationDirLock } from './claude-rotation-locks'
import {
  nudgeRunningSessions,
  oauthAccountForBackup,
  setLoginMeta,
  type RotationFolder
} from './claude-rotation-login-meta'
import { ROTATION_TIMING } from './claude-rotation-policy'
import type {
  RotationJournal,
  RotationStateFiles,
  RotationSwapKind
} from './claude-rotation-state-files'

export type RotationSwapDeps = {
  slots: RotationSlotStore
  files: RotationStateFiles
  /** First 8 characters of the account uuid the token belongs to; null when unknown. */
  whoami: (accessToken: string) => Promise<string | null>
  now: () => number
  sleep?: (ms: number) => Promise<void>
  /** Orca's records of the two folders' accounts, which follow the logins. */
  records?: {
    fingerprint: (accountId: string) => string | null
    /** Who a record says its login is; unlike the fingerprint, renaming it leaves this alone. */
    identity: (accountId: string) => string | null
    /** Resolves once the exchange is on disk; false when it could not be saved. */
    exchange: (a: string, b: string) => Promise<boolean>
    /** Resolves once the records as they stand are on disk; false when they could not be saved. */
    save: () => Promise<boolean>
  }
}

export type RotationSwapRequest = {
  reason: string
  kind: RotationSwapKind
  fromAccount: string | null
  toAccount: string | null
}

/** What the decision to swap was based on, checked again once the locks are held. */
export type RotationSwapGuard = {
  /** Hashes of the refresh tokens the decision saw in `a` and `b`. */
  aRefresh: string
  bRefresh: string
  /** A reason to stop, or null to go on; runs under the locks, right before the first write. */
  beforeWrite: () => Promise<string | null>
}

export type RotationSwapResult =
  | { ok: true; journal: RotationJournal }
  | { ok: false; detail: string }

export async function refreshLock(
  deps: RotationSwapDeps,
  ...folders: RotationFolder[]
): Promise<RotationDirLock> {
  const paths: string[] = []
  for (const folder of folders) {
    paths.push(...(await claudeRefreshLockPaths(folder.home)))
  }
  return new RotationDirLock(paths, deps.sleep)
}

/**
 * Removes the journal before its backups: a failure part way must not leave a journal whose
 * backup is gone. Backups left without a journal are never read, and the next swap overwrites them.
 */
export async function clearRotationJournal(
  deps: RotationSwapDeps,
  backups: RotationBackupServices
): Promise<void> {
  await deps.files.removeJournal()
  await deps.slots.remove(backups.a)
  await deps.slots.remove(backups.b)
}

/** The backup items a journal's swap wrote; journals saved without names used the shared pair. */
export function journalBackups(journal: RotationJournal): RotationBackupServices {
  return journal.backups ?? { a: ROTATION_JOURNAL_SERVICE_A, b: ROTATION_JOURNAL_SERVICE_B }
}

function backupOf(slot: ClaudeKeychainSlot, oauthAccount: unknown): ClaudeKeychainSlot {
  return {
    claudeAiOauth: oauthOf(slot),
    ...(oauthAccount === undefined ? {} : { oauthAccount })
  }
}

/** Exchanges Orca's records only from the arrangement opposite to `want`, so repeats are harmless. */
async function placeRecords(
  journal: RotationJournal,
  want: 'swapped' | 'original',
  deps: RotationSwapDeps
): Promise<boolean> {
  const records = deps.records
  const saved = journal.records
  if (!records || !saved) {
    return true
  }
  const ids = journal.identities
  if (ids && ids.a !== ids.b) {
    // A rename changes a record's fingerprint, not who it says its login is, so the identities
    // still tell which way the records lie. Matching neither, they describe another account:
    // the journal stays until they match, instead of ending with the records on the wrong folders.
    const a = records.identity(journal.a)
    const b = records.identity(journal.b)
    const lies =
      a === ids.a && b === ids.b ? 'original' : a === ids.b && b === ids.a ? 'swapped' : null
    if (lies === null) {
      return false
    }
    if (lies === want) {
      // A save that failed partway can leave the exchange in memory only: write it again.
      return records.save()
    }
    return records.exchange(journal.a, journal.b)
  }
  // Two records of one account, or a journal saved before identities: only fingerprints can tell.
  const a = records.fingerprint(journal.a)
  const b = records.fingerprint(journal.b)
  const original = a === saved.a && b === saved.b
  const swapped = a === saved.b && b === saved.a
  if (want === 'swapped' ? original && !swapped : swapped && !original) {
    return records.exchange(journal.a, journal.b)
  }
  return records.save()
}

/** The account details and records are in place, so the journal is no longer needed for them. */
export function metaPlaced(meta: string | undefined): meta is string {
  return meta === 'ok' || meta === 'skipped_no_file'
}

/** Gives each folder the account details of the login it holds: swapped, or back as they were. */
export async function placeLoginMeta(
  journal: RotationJournal,
  want: 'swapped' | 'original',
  deps: RotationSwapDeps
): Promise<string> {
  let backupA: ClaudeKeychainSlot | null
  let backupB: ClaudeKeychainSlot | null
  const backups = journalBackups(journal)
  try {
    backupA = await deps.slots.read(backups.a)
    backupB = await deps.slots.read(backups.b)
  } catch {
    return 'keychain_unavailable'
  }
  if (!backupA || !backupB) {
    return 'backup_missing'
  }
  const swapped = want === 'swapped'
  const meta = await setLoginMeta(
    journal.aFolder,
    journal.bFolder,
    swapped ? backupB.oauthAccount : backupA.oauthAccount,
    swapped ? backupA.oauthAccount : backupB.oauthAccount
  )
  if (!metaPlaced(meta)) {
    return meta
  }
  return (await placeRecords(journal, want, deps)) ? meta : 'records_unsaved'
}

/** Gives `a` the login of `b` and `b` the login of `a`; only `claudeAiOauth` moves. */
export async function swapFolderLogins(
  a: RotationFolder,
  b: RotationFolder,
  request: RotationSwapRequest,
  deps: RotationSwapDeps,
  guard?: RotationSwapGuard
): Promise<RotationSwapResult> {
  // An unreadable journal blocks too: overwriting it would drop the only copy of a login.
  if (await deps.files.journalExists()) {
    return { ok: false, detail: 'previous_swap_unverified' }
  }
  const lock = await refreshLock(deps, a, b)
  if (!(await lock.acquire(ROTATION_TIMING.lockWaitMs))) {
    return { ok: false, detail: 'refresh_in_progress' }
  }
  let wrote = false
  let journal: RotationJournal
  try {
    const slotA = await deps.slots.read(a.service)
    const slotB = await deps.slots.read(b.service)
    const oauthA = oauthOf(slotA)
    const oauthB = oauthOf(slotB)
    if (!slotA || !slotB || !hasRefreshToken(oauthA) || !hasRefreshToken(oauthB)) {
      return { ok: false, detail: 'missing_login' }
    }
    const aOldRefresh = tokenHash(oauthA.refreshToken)
    const bOldRefresh = tokenHash(oauthB.refreshToken)
    if (guard && (aOldRefresh !== guard.aRefresh || bOldRefresh !== guard.bRefresh)) {
      return { ok: false, detail: 'login_changed' }
    }
    const nextA = withOauth(slotA, oauthB)
    const nextB = withOauth(slotB, oauthA)
    let backupA: ClaudeKeychainSlot
    let backupB: ClaudeKeychainSlot
    try {
      backupA = backupOf(slotA, await oauthAccountForBackup(a))
      backupB = backupOf(slotB, await oauthAccountForBackup(b))
    } catch {
      return { ok: false, detail: 'meta_unreadable' }
    }
    const backups = rotationBackupServices(deps.files.dir)
    const fits =
      deps.slots.fits(a.service, nextA) &&
      deps.slots.fits(b.service, nextB) &&
      deps.slots.fits(backups.a, backupA) &&
      deps.slots.fits(backups.b, backupB)
    if (!fits) {
      return { ok: false, detail: 'slot_too_large' }
    }
    const backedUp =
      (await deps.slots.write(backups.a, backupA)) && (await deps.slots.write(backups.b, backupB))
    if (!backedUp) {
      await clearRotationJournal(deps, backups)
      return { ok: false, detail: 'backup_failed' }
    }
    journal = {
      at: deps.now(),
      a: a.accountId,
      b: b.accountId,
      aFolder: a,
      bFolder: b,
      step: 'begin',
      ...request,
      aOldRefresh,
      bOldRefresh,
      records: deps.records && {
        a: deps.records.fingerprint(a.accountId),
        b: deps.records.fingerprint(b.accountId)
      },
      identities: deps.records && {
        a: deps.records.identity(a.accountId),
        b: deps.records.identity(b.accountId)
      },
      backups
    }
    await deps.files.saveJournal(journal)
    // Checked once only the two live writes are left, so a session that starts while the backups
    // are written still keeps its folder.
    const blocked = await guard?.beforeWrite()
    if (blocked) {
      await clearRotationJournal(deps, backups)
      return { ok: false, detail: blocked }
    }
    wrote = true
    await lock.touch()
    if (!(await deps.slots.write(a.service, nextA))) {
      const restored = await deps.slots.write(a.service, slotA)
      if (restored) {
        await clearRotationJournal(deps, backups)
      }
      deps.files.log('swap_failed', { at: 'a', restored, a: a.accountId, b: b.accountId })
      return {
        ok: false,
        detail: restored ? 'first_write_failed' : 'first_write_failed_recovering'
      }
    }
    journal.step = 'a_written'
    await deps.files.saveJournal(journal)
    await lock.touch()
    if (!(await deps.slots.write(b.service, nextB))) {
      const restored =
        (await deps.slots.write(a.service, slotA)) && (await deps.slots.write(b.service, slotB))
      if (restored) {
        await clearRotationJournal(deps, backups)
      }
      deps.files.log('swap_failed', { at: 'b', restored, a: a.accountId, b: b.accountId })
      return {
        ok: false,
        detail: restored ? 'second_write_failed' : 'second_write_failed_recovering'
      }
    }
    journal.step = 'b_written'
    await deps.files.saveJournal(journal)
  } catch {
    return { ok: false, detail: wrote ? 'interrupted_recovering' : 'keychain_unavailable' }
  } finally {
    await lock.release()
    if (wrote) {
      await nudgeRunningSessions(a, b)
    }
  }
  journal.meta = await placeLoginMeta(journal, 'swapped', deps)
  await deps.files.saveJournal(journal)
  return { ok: true, journal }
}
