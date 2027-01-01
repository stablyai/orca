import type { BigIntStats } from 'node:fs'
import { chmod, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { bestEffortFsyncDirectory } from '#shared/secure-storage/secure-file-async-write'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  archiveWithoutOverwrite,
  preserveStageEntryOffPath,
  restoreHeldAtomic,
  restoreReadOnlyMode
} from './native-file-credential-archive'
import {
  hasReapableLockStagingEntry,
  reapAbandonedLockStagingDir,
  withCredentialSwitchLock
} from './native-file-credential-lock'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  PRIVATE_STAGE_ERROR,
  RECOVERY_CONFLICT,
  classifyStageEntries,
  credentialStagePaths,
  hasReadOnlyRollbackEntry,
  isActiveStageEntry,
  isRollbackStageEntry,
  lockStagingNonce,
  lstatBigIntOrNull,
  lstatOrNull,
  readLiveCredentialStrict,
  readValidLiveCredential,
  verifyPrivateStageDir,
  type ClassifiedStageEntries,
  type CredentialStagePaths
} from './native-file-credential-stage'

function assertLockHeld(isCompromised: () => boolean): void {
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
}

async function archiveStageEntries(
  paths: CredentialStagePaths,
  entries: readonly string[],
  isCompromised: () => boolean
): Promise<void> {
  for (const entry of entries) {
    assertLockHeld(isCompromised)
    await preserveStageEntryOffPath(join(paths.stageDir, entry), paths)
  }
}

async function cleanupTransientStageEntries(
  paths: CredentialStagePaths,
  classified: ClassifiedStageEntries,
  isCompromised: () => boolean
): Promise<void> {
  for (const entry of [...classified.probeEntries, ...classified.orphanTempEntries]) {
    assertLockHeld(isCompromised)
    await rm(join(paths.stageDir, entry), { force: true })
  }
  for (const { entry, nonce } of classified.lockStagingEntries) {
    assertLockHeld(isCompromised)
    await reapAbandonedLockStagingDir(join(paths.stageDir, entry), nonce)
  }
}

type StageRecoveryResult = {
  recovered: boolean
  liveCredential: AntigravityNativeCredential | null
}

type StaleStage = {
  path: string
  paths: CredentialStagePaths
  classified: ClassifiedStageEntries
  readRaw: (file: string) => Promise<string | null>
  parseCredential: (raw: string) => AntigravityNativeCredential
  isCompromised: () => boolean
}

// agy treats an empty token as no login, so all-empty holds are an interrupted placeholder displacement.
async function isEmptyLoginWithEmptyHolds(stage: StaleStage): Promise<boolean> {
  const { path, paths, classified, readRaw } = stage
  const holds = [
    ...classified.prePublishHolds.map(({ entry }) => entry),
    ...classified.postPublishHolds,
    ...classified.rollbackEntries
  ]
  const metas = await Promise.all(holds.map((entry) => lstatOrNull(join(paths.stageDir, entry))))
  const holdsEmpty = metas.every((meta) => !meta || (meta.isFile() && meta.size === 0))
  return holdsEmpty && (await readRaw(path).catch(() => undefined)) === null
}

/** The live file is back or was never gone: its leftovers can go, unproven ones to the archive. */
async function clearStageBesideLiveFile(
  stage: StaleStage,
  targetMeta: BigIntStats
): Promise<AntigravityNativeCredential | null> {
  const { path, paths, classified, readRaw, parseCredential, isCompromised } = stage
  const liveCredential = await readValidLiveCredential(path, readRaw, parseCredential)
  if (!liveCredential && !(await isEmptyLoginWithEmptyHolds(stage))) {
    throw new Error(RECOVERY_CONFLICT)
  }
  await bestEffortFsyncDirectory(paths.dir)
  await cleanupTransientStageEntries(paths, classified, isCompromised)
  for (const { entry, tempEntry } of classified.prePublishHolds) {
    const heldPath = join(paths.stageDir, entry)
    const heldMeta = await lstatOrNull(heldPath)
    assertLockHeld(isCompromised)
    await (heldMeta?.isDirectory()
      ? archiveWithoutOverwrite(heldPath, paths, 'unconfirmed')
      : rm(heldPath, { force: true }))
    await removePairedTemp(stage, tempEntry)
  }
  for (const entry of [...classified.postPublishHolds, ...classified.rollbackEntries]) {
    const stagePath = join(paths.stageDir, entry)
    const stageBig = await lstatBigIntOrNull(stagePath)
    assertLockHeld(isCompromised)
    // Same inode proves the file was restored live; a different inode may hold unverified displaced bytes.
    if (stageBig && stageBig.dev === targetMeta.dev && stageBig.ino === targetMeta.ino) {
      await rm(stagePath, { force: true })
    } else if (stageBig) {
      await preserveStageEntryOffPath(stagePath, paths)
    }
  }
  return liveCredential
}

async function removePairedTemp(stage: StaleStage, tempEntry: string | null): Promise<void> {
  if (tempEntry) {
    assertLockHeld(stage.isCompromised)
    await rm(join(stage.paths.stageDir, tempEntry), { force: true })
  }
}

/** Throws unless the held file may become the live file again; false when it is gone. */
async function verifyRestorableHold(stage: StaleStage, heldPath: string): Promise<boolean> {
  const heldMeta = await lstatOrNull(heldPath)
  if (!heldMeta) {
    return false
  }
  if (heldMeta.isDirectory()) {
    throw new Error(RECOVERY_CONFLICT)
  }
  if (
    heldMeta.isFile() &&
    (heldMeta.size > MAX_ANTIGRAVITY_CREDENTIAL_BYTES || (heldMeta.mode & 0o077) !== 0)
  ) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  if (heldMeta.isFile() && heldMeta.nlink === 1 && (heldMeta.mode & 0o777) === 0o400) {
    assertLockHeld(stage.isCompromised)
    await chmod(heldPath, 0o600)
  }
  // An empty hold is a displaced no-login placeholder; restore it as it was.
  if (
    heldMeta.isFile() &&
    heldMeta.size > 0 &&
    !(await readValidLiveCredential(heldPath, stage.readRaw, stage.parseCredential))
  ) {
    throw new Error(RECOVERY_CONFLICT)
  }
  return true
}

/** A switch stopped between moving the live file away and publishing: put the first held file back. */
async function restoreInterruptedSwitch(stage: StaleStage): Promise<StageRecoveryResult> {
  const { path, paths, classified, readRaw, parseCredential, isCompromised } = stage
  const [primary, ...extraHolds] = classified.prePublishHolds
  const primaryHeld = join(paths.stageDir, primary!.entry)
  if (!(await verifyRestorableHold(stage, primaryHeld))) {
    return { recovered: false, liveCredential: null }
  }
  const { restored, competing } = await restoreHeldAtomic(
    primaryHeld,
    paths,
    path,
    readRaw,
    parseCredential,
    isCompromised
  )
  await removePairedTemp(stage, primary!.tempEntry)
  for (const extra of extraHolds) {
    assertLockHeld(isCompromised)
    await preserveStageEntryOffPath(join(paths.stageDir, extra.entry), paths)
    await removePairedTemp(stage, extra.tempEntry)
  }
  await archiveStageEntries(
    paths,
    [...classified.postPublishHolds, ...classified.rollbackEntries],
    isCompromised
  )
  await cleanupTransientStageEntries(paths, classified, isCompromised)
  const liveCredential =
    competing ?? (await readLiveCredentialStrict(path, readRaw, parseCredential))
  return { recovered: restored, liveCredential }
}

/** Nothing live and nothing to restore: a logout, unless an old rollback file has to be solved by hand. */
async function acceptMissingLiveFile(stage: StaleStage): Promise<void> {
  const { paths, classified, isCompromised } = stage
  await archiveStageEntries(paths, classified.postPublishHolds, isCompromised)
  await cleanupTransientStageEntries(paths, classified, isCompromised)
  if (classified.rollbackEntries.length === 0) {
    // Missing `<id>.tmp` proves `rename(temp, path)` already committed; an absent live token is an explicit logout.
    await bestEffortFsyncDirectory(paths.stageDir)
    return
  }
  // An absent live token with legacy `.rollback` entries must not be auto-restored (may follow post-publish logout).
  for (const entry of classified.rollbackEntries) {
    assertLockHeld(isCompromised)
    await restoreReadOnlyMode(join(paths.stageDir, entry))
  }
  throw new Error(RECOVERY_CONFLICT)
}

export async function reconcileStaleStageUnlocked(
  path: string,
  paths: CredentialStagePaths,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  isCompromised: () => boolean,
  needLiveCredential = true
): Promise<StageRecoveryResult> {
  const entries = await readdir(paths.stageDir)
  // Classify all entries before deleting any `.tmp` so attempt-ID pairing with `.held` stays intact.
  const classified = classifyStageEntries(paths.base, entries)
  const targetMeta = await lstatBigIntOrNull(path)
  if (
    classified.prePublishHolds.length === 0 &&
    classified.postPublishHolds.length === 0 &&
    classified.rollbackEntries.length === 0
  ) {
    await cleanupTransientStageEntries(paths, classified, isCompromised)
    const liveCredential =
      needLiveCredential && targetMeta
        ? await readLiveCredentialStrict(path, readRaw, parseCredential)
        : null
    return { recovered: false, liveCredential }
  }
  assertLockHeld(isCompromised)
  const stage: StaleStage = { path, paths, classified, readRaw, parseCredential, isCompromised }
  if (targetMeta) {
    return { recovered: false, liveCredential: await clearStageBesideLiveFile(stage, targetMeta) }
  }
  if (classified.prePublishHolds.length > 0) {
    return await restoreInterruptedSwitch(stage)
  }
  await acceptMissingLiveFile(stage)
  return { recovered: false, liveCredential: null }
}

/** Recovers or reaps any active stage artifacts on POSIX; returns the post-lock credential when reconciled. */
export async function reconcilePosixCredentialStage(
  path: string,
  pathWasPresent: boolean,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  options: { maxAttempts?: number } = {}
): Promise<
  | { reconciled: true; credential: AntigravityNativeCredential | null }
  | { reconciled: false; stageExists: boolean }
> {
  const paths = credentialStagePaths(path)
  try {
    await verifyPrivateStageDir(paths.stageDir)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { reconciled: false, stageExists: false }
    }
    throw error
  }
  let entries: string[]
  try {
    entries = await readdir(paths.stageDir)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { reconciled: false, stageExists: false }
    }
    throw error
  }
  const hasActive = entries.some((entry) => isActiveStageEntry(paths.base, entry, pathWasPresent))
  if (
    !hasActive &&
    !(await hasReapableLockStagingEntry(paths.stageDir, paths.base, entries, lockStagingNonce))
  ) {
    return { reconciled: false, stageExists: true }
  }
  const onlyRollbackConflict =
    !pathWasPresent &&
    entries.some((entry) => isRollbackStageEntry(paths.base, entry)) &&
    entries.every(
      (entry) =>
        isRollbackStageEntry(paths.base, entry) || !isActiveStageEntry(paths.base, entry, false)
    )
  if (
    onlyRollbackConflict &&
    (await lstatOrNull(path)) === null &&
    !(await hasReadOnlyRollbackEntry(paths.stageDir, paths.base, entries)) &&
    !(await hasReapableLockStagingEntry(paths.stageDir, paths.base, entries, lockStagingNonce))
  ) {
    throw new Error(RECOVERY_CONFLICT)
  }
  const lockOptions =
    options.maxAttempts !== undefined
      ? { maxAttempts: options.maxAttempts }
      : pathWasPresent
        ? { maxAttempts: 0 }
        : {}
  try {
    return await withCredentialSwitchLock(
      paths,
      async (isCompromised) => {
        const { liveCredential } = await reconcileStaleStageUnlocked(
          path,
          paths,
          readRaw,
          parseCredential,
          isCompromised,
          true
        )
        return { reconciled: true as const, credential: liveCredential }
      },
      lockOptions
    )
  } catch (error) {
    // When a valid live credential is already readable, skip opportunistic cleanup if another lock is held.
    if (pathWasPresent && errnoCodeOrUnknown(error) === 'ELOCKED') {
      return { reconciled: false, stageExists: true }
    }
    throw error
  }
}
