import { randomBytes } from 'node:crypto'
import { link, lstat, mkdir, readdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'
import { bestEffortFsyncDirectory } from '../../shared/secure-storage/secure-file-async-write'
import {
  PRIVATE_STAGE_ERROR,
  RECOVERY_CONFLICT,
  lstatBigIntOrNull,
  lstatOrNull,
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

export async function restoreHeldWithoutOverwrite(held: string, target: string): Promise<boolean> {
  const meta = await lstat(held)
  if (meta.isSymbolicLink()) {
    try {
      await symlink(await readlink(held), target)
      return true
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        return false
      }
      throw error
    }
  }
  if (meta.isDirectory()) {
    if ((await lstatOrNull(target)) !== null) {
      return false
    }
    try {
      await rename(held, target)
      return true
    } catch (error) {
      if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(errnoCodeOrUnknown(error))) {
        return false
      }
      throw error
    }
  }
  return linkFileWithoutOverwrite(held, target)
}
