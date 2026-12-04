import { chmod, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { bestEffortFsyncDirectory } from '../../shared/secure-storage/secure-file-async-write'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  archiveWithoutOverwrite,
  restoreHeldWithoutOverwrite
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
  credentialStagePaths,
  hasReadOnlyRollbackEntry,
  isActiveStageEntry,
  isAttemptTempEntry,
  isHeldStageEntry,
  isRollbackStageEntry,
  lockStagingNonce,
  lstatBigIntOrNull,
  lstatOrNull,
  readLiveCredentialStrict,
  readValidLiveCredential,
  verifyPrivateStageDir,
  type CredentialStagePaths
} from './native-file-credential-stage'

function assertLockHeld(isCompromised: () => boolean): void {
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
}

async function restoreReadOnlyMode(filePath: string): Promise<void> {
  const meta = await lstatOrNull(filePath)
  if (meta?.isFile() && meta.nlink === 1 && (meta.mode & 0o777) === 0o400) {
    await chmod(filePath, 0o600)
  }
}

async function preserveRollbackOffPath(
  rollbackPath: string,
  paths: CredentialStagePaths
): Promise<void> {
  await restoreReadOnlyMode(rollbackPath)
  await archiveWithoutOverwrite(rollbackPath, paths, 'unconfirmed')
}

export async function transitionHeldToRollback(
  heldPath: string,
  rollbackPath: string,
  isCompromised: () => boolean
): Promise<boolean> {
  try {
    await rename(heldPath, rollbackPath)
    return true
  } catch (error) {
    if (isCompromised() && errnoCodeOrUnknown(error) === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function restoreHeldViaRollback(
  heldPath: string,
  rollbackPath: string,
  paths: CredentialStagePaths,
  targetPath: string,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  isCompromised: () => boolean
): Promise<{ restored: boolean; competing: AntigravityNativeCredential | null }> {
  assertLockHeld(isCompromised)
  // Keep `heldPath` auto-recoverable until the canonical path is restored or confirmed live.
  const restored = await restoreHeldWithoutOverwrite(heldPath, targetPath)
  let competing: AntigravityNativeCredential | null = null
  if (!restored) {
    competing = await readValidLiveCredential(targetPath, readRaw, parseCredential)
    if (!competing) {
      throw new Error(RECOVERY_CONFLICT)
    }
  }
  // Canonical token is now live; move held to rollback and persist dir before stageDir so rollback never outlives an unpersisted link.
  const movedToRollback = await transitionHeldToRollback(heldPath, rollbackPath, isCompromised)
  await bestEffortFsyncDirectory(paths.dir)
  if (movedToRollback) {
    await bestEffortFsyncDirectory(paths.stageDir)
    if (!isCompromised()) {
      await rm(rollbackPath, { force: true })
    }
  }
  return { restored, competing }
}

export async function reconcileStaleStageUnlocked(
  path: string,
  paths: CredentialStagePaths,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  isCompromised: () => boolean,
  needLiveCredential = true
): Promise<{ recovered: boolean; liveCredential: AntigravityNativeCredential | null }> {
  const entries = await readdir(paths.stageDir)
  const heldPaths: string[] = []
  const rollbackPaths: string[] = []
  for (const entry of entries) {
    if (isAttemptTempEntry(paths.base, entry)) {
      assertLockHeld(isCompromised)
      await rm(join(paths.stageDir, entry), { force: true })
    } else if (isHeldStageEntry(paths.base, entry)) {
      heldPaths.push(join(paths.stageDir, entry))
    } else if (isRollbackStageEntry(paths.base, entry)) {
      rollbackPaths.push(join(paths.stageDir, entry))
    } else {
      const nonce = lockStagingNonce(paths.base, entry)
      if (nonce) {
        assertLockHeld(isCompromised)
        await reapAbandonedLockStagingDir(join(paths.stageDir, entry), nonce)
      }
    }
  }
  const targetMeta = await lstatBigIntOrNull(path)
  if (heldPaths.length === 0 && rollbackPaths.length === 0) {
    const liveCredential =
      needLiveCredential && targetMeta
        ? await readLiveCredentialStrict(path, readRaw, parseCredential)
        : null
    return { recovered: false, liveCredential }
  }
  assertLockHeld(isCompromised)
  if (targetMeta) {
    const liveCredential = await readValidLiveCredential(path, readRaw, parseCredential)
    if (!liveCredential) {
      throw new Error(RECOVERY_CONFLICT)
    }
    await bestEffortFsyncDirectory(paths.dir)
    for (const heldPath of heldPaths) {
      const heldMeta = await lstatOrNull(heldPath)
      assertLockHeld(isCompromised)
      await (heldMeta?.isDirectory()
        ? archiveWithoutOverwrite(heldPath, paths, 'unconfirmed')
        : rm(heldPath, { force: true }))
    }
    for (const rollbackPath of rollbackPaths) {
      const rollbackBig = await lstatBigIntOrNull(rollbackPath)
      assertLockHeld(isCompromised)
      // Same inode proves rollback was restored live; a different inode may hold unverified displaced bytes.
      if (rollbackBig && rollbackBig.dev === targetMeta.dev && rollbackBig.ino === targetMeta.ino) {
        await rm(rollbackPath, { force: true })
      } else if (rollbackBig) {
        await preserveRollbackOffPath(rollbackPath, paths)
      }
    }
    return { recovered: false, liveCredential }
  }
  if (heldPaths.length > 0) {
    for (const rollbackPath of rollbackPaths) {
      assertLockHeld(isCompromised)
      await preserveRollbackOffPath(rollbackPath, paths)
    }
    const [primaryHeld, ...extraHolds] = heldPaths
    const heldMeta = await lstatOrNull(primaryHeld!)
    if (!heldMeta) {
      return { recovered: false, liveCredential: null }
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
      await chmod(primaryHeld!, 0o600)
    }
    if (
      heldMeta.isFile() &&
      !(await readValidLiveCredential(primaryHeld!, readRaw, parseCredential))
    ) {
      throw new Error(RECOVERY_CONFLICT)
    }
    const rollbackPath = primaryHeld!.replace(/\.held$/, '.rollback')
    const { restored, competing } = await restoreHeldViaRollback(
      primaryHeld!,
      rollbackPath,
      paths,
      path,
      readRaw,
      parseCredential,
      isCompromised
    )
    for (const extra of extraHolds) {
      assertLockHeld(isCompromised)
      await archiveWithoutOverwrite(extra, paths, 'unconfirmed')
    }
    const liveCredential =
      competing ?? (await readLiveCredentialStrict(path, readRaw, parseCredential))
    return { recovered: restored, liveCredential }
  }
  // An absent live token with only `.rollback` must not be auto-restored (may follow post-publish logout).
  for (const rollbackPath of rollbackPaths) {
    await restoreReadOnlyMode(rollbackPath)
  }
  throw new Error(RECOVERY_CONFLICT)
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
