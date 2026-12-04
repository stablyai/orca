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
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  PRIVATE_STAGE_ERROR,
  RECOVERY_CONFLICT,
  credentialStagePaths,
  isActiveStageEntry,
  isAttemptTempEntry,
  isHeldStageEntry,
  isRollbackStageEntry,
  lstatBigIntOrNull,
  lstatOrNull,
  readLiveCredentialStrict,
  readValidLiveCredential,
  verifyPrivateStageDir,
  withCredentialSwitchLock,
  type CredentialStagePaths
} from './native-file-credential-stage'

async function preserveRollbackOffPath(
  rollbackPath: string,
  paths: CredentialStagePaths
): Promise<void> {
  const meta = await lstatOrNull(rollbackPath)
  if (!meta) {
    return
  }
  if (meta.isFile() && meta.nlink === 1 && (meta.mode & 0o777) === 0o400) {
    await chmod(rollbackPath, 0o600)
  }
  await archiveWithoutOverwrite(rollbackPath, paths, 'unconfirmed')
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
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  // Transition to non-auto-restoring rollback before exposing the live link so a later logout cannot resurrect it.
  await rename(heldPath, rollbackPath)
  await bestEffortFsyncDirectory(paths.stageDir)
  let restored = false
  try {
    restored = await restoreHeldWithoutOverwrite(rollbackPath, targetPath)
  } catch (error) {
    if (!isCompromised()) {
      await rename(rollbackPath, heldPath).catch(() => {})
      await bestEffortFsyncDirectory(paths.stageDir).catch(() => {})
    }
    throw error
  }
  let competing: AntigravityNativeCredential | null = null
  if (!restored) {
    competing = await readValidLiveCredential(targetPath, readRaw, parseCredential)
    if (!competing) {
      throw new Error(RECOVERY_CONFLICT)
    }
  }
  await bestEffortFsyncDirectory(paths.dir)
  if (!isCompromised()) {
    await rm(rollbackPath, { force: true })
  }
  return { restored, competing }
}

export async function restoreAfterPublishError(
  heldPath: string,
  rollbackPath: string,
  paths: CredentialStagePaths,
  targetPath: string,
  priorMode: number | null,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  isCompromised: () => boolean
): Promise<void> {
  if (isCompromised()) {
    return
  }
  try {
    if (!(await lstatOrNull(rollbackPath))) {
      if (!(await lstatOrNull(heldPath))) {
        return
      }
      if (priorMode !== null) {
        await chmod(heldPath, priorMode).catch(() => {})
      }
      await restoreHeldViaRollback(
        heldPath,
        rollbackPath,
        paths,
        targetPath,
        readRaw,
        parseCredential,
        isCompromised
      )
      return
    }
    if (priorMode !== null) {
      await chmod(rollbackPath, priorMode).catch(() => {})
    }
    let restored = false
    try {
      restored = await restoreHeldWithoutOverwrite(rollbackPath, targetPath)
    } catch {
      if (!isCompromised()) {
        await rename(rollbackPath, heldPath).catch(() => {})
        await bestEffortFsyncDirectory(paths.stageDir).catch(() => {})
      }
      return
    }
    if (restored || (await readValidLiveCredential(targetPath, readRaw, parseCredential))) {
      await bestEffortFsyncDirectory(paths.dir)
      if (!isCompromised()) {
        await rm(rollbackPath, { force: true })
      }
    }
  } catch {}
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
      if (isCompromised()) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      await rm(join(paths.stageDir, entry), { force: true })
    } else if (isHeldStageEntry(paths.base, entry)) {
      heldPaths.push(join(paths.stageDir, entry))
    } else if (isRollbackStageEntry(paths.base, entry)) {
      rollbackPaths.push(join(paths.stageDir, entry))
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
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  if (targetMeta) {
    const liveCredential = await readValidLiveCredential(path, readRaw, parseCredential)
    if (!liveCredential) {
      throw new Error(RECOVERY_CONFLICT)
    }
    await bestEffortFsyncDirectory(paths.dir)
    if (isCompromised()) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    for (const heldPath of heldPaths) {
      const heldMeta = await lstatOrNull(heldPath)
      await (heldMeta?.isDirectory()
        ? archiveWithoutOverwrite(heldPath, paths, 'unconfirmed')
        : rm(heldPath, { force: true }))
    }
    for (const rollbackPath of rollbackPaths) {
      const rollbackBig = await lstatBigIntOrNull(rollbackPath)
      // Same inode proves rollback was restored live; a different inode may hold unverified displaced bytes.
      if (rollbackBig && rollbackBig.dev === targetMeta.dev && rollbackBig.ino === targetMeta.ino) {
        await rm(rollbackPath, { force: true })
      } else if (rollbackBig) {
        await preserveRollbackOffPath(rollbackPath, paths)
      }
    }
    return { recovered: false, liveCredential }
  }
  for (const rollbackPath of rollbackPaths) {
    await preserveRollbackOffPath(rollbackPath, paths)
  }
  if (heldPaths.length > 0) {
    const [primaryHeld, ...extraHolds] = heldPaths
    const heldMeta = await lstatOrNull(primaryHeld!)
    if (!heldMeta) {
      return { recovered: false, liveCredential: null }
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
      await archiveWithoutOverwrite(extra, paths, 'unconfirmed')
    }
    const liveCredential =
      competing ?? (await readLiveCredentialStrict(path, readRaw, parseCredential))
    return { recovered: restored, liveCredential }
  }
  return { recovered: false, liveCredential: null }
}

/** Recovers or reaps any active stage artifacts on POSIX; returns the post-lock credential when reconciled. */
export async function reconcilePosixCredentialStage(
  path: string,
  pathWasPresent: boolean,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential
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
  if (!entries.some((entry) => isActiveStageEntry(paths.base, entry, pathWasPresent))) {
    return { reconciled: false, stageExists: true }
  }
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
      pathWasPresent ? { maxAttempts: 0 } : {}
    )
  } catch (error) {
    // When a valid live credential is already readable, skip opportunistic cleanup if another lock is held.
    if (pathWasPresent && errnoCodeOrUnknown(error) === 'ELOCKED') {
      return { reconciled: false, stageExists: true }
    }
    throw error
  }
}
