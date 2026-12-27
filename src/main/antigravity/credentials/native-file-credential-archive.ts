import { randomBytes } from 'node:crypto'
import { chmod, link, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isSafeOwnedDirectory } from '../../../shared/secure-storage/owned-private-directory'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  PRIVATE_STAGE_ERROR,
  RECOVERY_CONFLICT,
  lstatBigIntOrNull,
  lstatOrNull,
  readValidLiveCredential,
  type CredentialStagePaths
} from './native-file-credential-stage'

export async function linkFileWithoutOverwrite(source: string, target: string): Promise<boolean> {
  try {
    await link(source, target)
    return true
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

export async function archiveWithoutOverwrite(
  source: string,
  paths: CredentialStagePaths,
  suffix: 'unconfirmed' | 'conflict'
): Promise<void> {
  try {
    await mkdir(paths.archiveDir, { mode: 0o700 })
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  if (!isSafeOwnedDirectory(await lstat(paths.archiveDir))) {
    throw new Error(PRIVATE_STAGE_ERROR)
  }
  const sourceMeta = await lstatBigIntOrNull(source)
  if (!sourceMeta) {
    return
  }
  if (sourceMeta.isDirectory()) {
    const dest = join(paths.archiveDir, `${paths.base}.${randomBytes(8).toString('hex')}.${suffix}`)
    await rename(source, dest)
    await bestEffortFsyncDirectory(paths.archiveDir)
    return
  }
  if (sourceMeta.nlink > 1n) {
    const existing = await readdir(paths.archiveDir)
    for (const name of existing) {
      if (!name.startsWith(`${paths.base}.`) || !name.endsWith(`.${suffix}`)) {
        continue
      }
      const candidate = await lstatBigIntOrNull(join(paths.archiveDir, name))
      if (candidate && candidate.dev === sourceMeta.dev && candidate.ino === sourceMeta.ino) {
        await bestEffortFsyncDirectory(paths.archiveDir)
        await rm(source, { force: true })
        return
      }
    }
  }
  const primary = join(paths.archiveDir, `${paths.base}.${suffix}`)
  const archived =
    (await linkFileWithoutOverwrite(source, primary)) ||
    (await linkFileWithoutOverwrite(
      source,
      join(paths.archiveDir, `${paths.base}.${randomBytes(8).toString('hex')}.${suffix}`)
    ))
  if (!archived) {
    throw new Error(RECOVERY_CONFLICT)
  }
  await bestEffortFsyncDirectory(paths.archiveDir)
  await rm(source, { force: true })
}

export async function restoreReadOnlyMode(filePath: string): Promise<void> {
  const meta = await lstatOrNull(filePath)
  if (meta?.isFile() && meta.nlink === 1 && (meta.mode & 0o777) === 0o400) {
    await chmod(filePath, 0o600)
  }
}

export async function preserveStageEntryOffPath(
  stagePath: string,
  paths: CredentialStagePaths
): Promise<void> {
  await restoreReadOnlyMode(stagePath)
  await archiveWithoutOverwrite(stagePath, paths, 'unconfirmed')
}

export async function restoreHeldAtomic(
  heldPath: string,
  paths: CredentialStagePaths,
  targetPath: string,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  isCompromised: () => boolean
): Promise<{ restored: boolean; competing: AntigravityNativeCredential | null }> {
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  const heldMeta = await lstatOrNull(heldPath)
  if (!heldMeta) {
    const competing = await readValidLiveCredential(targetPath, readRaw, parseCredential)
    if (!competing) {
      throw new Error(RECOVERY_CONFLICT)
    }
    return { restored: false, competing }
  }
  if (heldMeta.isDirectory()) {
    throw new Error(RECOVERY_CONFLICT)
  }
  if ((await lstatOrNull(targetPath)) === null) {
    if (isCompromised()) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    try {
      // Single atomic rename installs `targetPath` and deletes `heldPath` together (Node lacks RENAME_NOREPLACE; lstat above guards the normal race).
      await rename(heldPath, targetPath)
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EISDIR') {
        throw new Error(RECOVERY_CONFLICT)
      }
      throw error
    }
    await bestEffortFsyncDirectory(paths.dir)
    await bestEffortFsyncDirectory(paths.stageDir)
    return { restored: true, competing: null }
  }
  const competing = await readValidLiveCredential(targetPath, readRaw, parseCredential)
  if (!competing) {
    throw new Error(RECOVERY_CONFLICT)
  }
  await bestEffortFsyncDirectory(paths.dir)
  if (isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  await rm(heldPath, { force: true })
  await bestEffortFsyncDirectory(paths.stageDir)
  return { restored: false, competing }
}
