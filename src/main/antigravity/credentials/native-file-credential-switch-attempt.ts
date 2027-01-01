import { constants } from 'node:fs'
import { chmod, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { bestEffortFsyncDirectory } from '#shared/secure-storage/secure-file-async-write'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  archiveWithoutOverwrite,
  linkFileWithoutOverwrite,
  restoreHeldAtomic
} from './native-file-credential-archive'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  RECOVERY_CONFLICT,
  decodeUtf8CredentialBytes,
  lstatBigIntOrNull,
  lstatOrNull,
  markPublishedError,
  readPrivateHandleBounded,
  readValidLiveCredential,
  type AttemptStageFiles,
  type CredentialStagePaths
} from './native-file-credential-stage'

const POSIX_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
export const POSIX_CREATE_PRIVATE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)

/** One try to replace the credential file, and how far it has come. */
export type CredentialSwitchAttempt = {
  readonly path: string
  readonly paths: CredentialStagePaths
  readonly files: AttemptStageFiles
  readonly expected: string | null
  readonly readRaw: (file: string) => Promise<string | null>
  readonly parseCredential: (raw: string) => AntigravityNativeCredential
  readonly isCompromised: () => boolean
  readonly beforeWrite: (() => void | Promise<void>) | undefined
  heldHandle: FileHandle | undefined
  /** Mode to give back to the held file, which is read-only while it is checked. */
  priorMode: number | null
  heldCreated: boolean
  published: boolean
  tempConsumed: boolean
}

type HeldFileStamp = { size: bigint; mtimeNs: bigint }

function assertSwitchLockHeld(attempt: CredentialSwitchAttempt): void {
  if (attempt.isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
}

async function releaseHeldHandle(attempt: CredentialSwitchAttempt): Promise<void> {
  if (attempt.priorMode !== null && !attempt.isCompromised()) {
    await attempt.heldHandle?.chmod(attempt.priorMode).catch(() => {})
  }
  await attempt.heldHandle?.close().catch(() => {})
  attempt.heldHandle = undefined
}

async function linkTempToLivePath(attempt: CredentialSwitchAttempt): Promise<void> {
  if (
    attempt.isCompromised() ||
    !(await linkFileWithoutOverwrite(attempt.files.temp, attempt.path))
  ) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  attempt.published = true
}

/** Publishes where no credential file exists, so nothing has to be held. */
export async function publishFirstCredential(attempt: CredentialSwitchAttempt): Promise<void> {
  await attempt.beforeWrite?.()
  await linkTempToLivePath(attempt)
  try {
    await bestEffortFsyncDirectory(attempt.paths.dir)
    await rm(attempt.files.temp, { force: true })
    attempt.tempConsumed = true
  } catch (error) {
    throw markPublishedError(error)
  }
}

/** Moves the live file to `<id>.held`, where it can be checked and put back. */
export async function holdLiveFile(attempt: CredentialSwitchAttempt): Promise<void> {
  const { path, files } = attempt
  // Refuse to displace a directory: pre-creating a regular sentinel makes POSIX rename(dir, file) fail atomically with ENOTDIR.
  const live = await lstatBigIntOrNull(path)
  if (!live || live.isDirectory() || attempt.isCompromised()) {
    throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  }
  const sentinel = await open(files.held, POSIX_CREATE_PRIVATE_FLAGS, 0o600)
  await sentinel.close()
  try {
    assertSwitchLockHeld(attempt)
    await rename(path, files.held)
    attempt.heldCreated = true
  } catch (error) {
    await rm(files.held, { force: true }).catch(() => {})
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    throw error
  }
}

/** Opens the held file; null unless it is private and holds exactly the expected credential. */
export async function openHeldFileIfExpected(
  attempt: CredentialSwitchAttempt
): Promise<HeldFileStamp | null> {
  try {
    const handle = await open(attempt.files.held, POSIX_READ_FLAGS)
    attempt.heldHandle = handle
    const initial = await handle.stat({ bigint: true })
    if (
      !initial.isFile() ||
      initial.size > BigInt(MAX_ANTIGRAVITY_CREDENTIAL_BYTES) ||
      (initial.mode & 0o077n) !== 0n
    ) {
      return null
    }
    if (initial.nlink === 1n && (initial.mode & 0o777n) === 0o600n) {
      await handle.chmod(0o400)
      attempt.priorMode = 0o600
    }
    const stamp = await handle.stat({ bigint: true })
    const bytes = await readPrivateHandleBounded(handle, Number(stamp.size))
    return decodeUtf8CredentialBytes(bytes) === (attempt.expected ?? '') ? stamp : null
  } catch {
    return null
  }
}

/** The live file was not the one this switch was asked to replace. */
export async function putBackUnexpectedFile(attempt: CredentialSwitchAttempt): Promise<never> {
  const { path, paths, files, readRaw, parseCredential, isCompromised } = attempt
  await releaseHeldHandle(attempt)
  if ((await lstatBigIntOrNull(files.held))?.isDirectory()) {
    throw new Error(RECOVERY_CONFLICT)
  }
  await restoreHeldAtomic(files.held, paths, path, readRaw, parseCredential, isCompromised)
  throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
}

/** Another program can still write to the held file through a handle it had open. */
async function heldFileChanged(
  attempt: CredentialSwitchAttempt,
  stamp: HeldFileStamp
): Promise<boolean> {
  const after = await attempt.heldHandle?.stat({ bigint: true })
  return after?.size !== stamp.size || after?.mtimeNs !== stamp.mtimeNs
}

/** Another program wrote a credential while the live path was empty; a valid one wins. */
export async function yieldToNewLiveFile(
  attempt: CredentialSwitchAttempt,
  stamp: HeldFileStamp
): Promise<never> {
  const { path, paths, files } = attempt
  const validLive = await readValidLiveCredential(path, attempt.readRaw, attempt.parseCredential)
  const changed = await heldFileChanged(attempt, stamp)
  if (validLive || (attempt.expected === null && !changed)) {
    await bestEffortFsyncDirectory(paths.dir)
    await releaseHeldHandle(attempt)
    if (!attempt.isCompromised()) {
      await (changed
        ? archiveWithoutOverwrite(files.held, paths, 'conflict')
        : rm(files.held, { force: true }))
      await bestEffortFsyncDirectory(paths.stageDir)
    }
  } else {
    await releaseHeldHandle(attempt)
  }
  throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
}

async function restoreAfterPublishError(attempt: CredentialSwitchAttempt): Promise<void> {
  const { path, paths, files, priorMode, readRaw, parseCredential, isCompromised } = attempt
  if (isCompromised()) {
    return
  }
  try {
    if (!(await lstatOrNull(files.held))) {
      return
    }
    if (priorMode !== null) {
      await chmod(files.held, priorMode).catch(() => {})
    }
    await restoreHeldAtomic(files.held, paths, path, readRaw, parseCredential, isCompromised)
  } catch {
    // The publish error is the one to report; the held file stays for recovery.
  }
}

/** Puts the new credential on the empty live path, or the held one back when that fails. */
export async function publishOverHeldFile(attempt: CredentialSwitchAttempt): Promise<void> {
  try {
    assertSwitchLockHeld(attempt)
    if (attempt.beforeWrite || attempt.expected === null) {
      await attempt.beforeWrite?.()
      await linkTempToLivePath(attempt)
    } else {
      // Single atomic rename publishes B and deletes `<id>.tmp` together (Node lacks RENAME_NOREPLACE; lstat above guards the normal race).
      await rename(attempt.files.temp, attempt.path)
      attempt.published = true
      attempt.tempConsumed = true
    }
  } catch (error) {
    await releaseHeldHandle(attempt)
    await restoreAfterPublishError(attempt)
    throw error
  }
}

/** Removes the replaced credential, or archives it when another program wrote to it meanwhile. */
export async function discardHeldFile(
  attempt: CredentialSwitchAttempt,
  stamp: HeldFileStamp
): Promise<void> {
  const { paths, files } = attempt
  try {
    await bestEffortFsyncDirectory(paths.dir)
    if (await heldFileChanged(attempt, stamp)) {
      await releaseHeldHandle(attempt)
      if (!attempt.isCompromised()) {
        await archiveWithoutOverwrite(files.held, paths, 'conflict')
        await bestEffortFsyncDirectory(paths.stageDir)
      }
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    if (!attempt.tempConsumed) {
      await rm(files.temp, { force: true }).catch(() => rm(files.temp, { force: true }))
      attempt.tempConsumed = true
    }
    await bestEffortFsyncDirectory(paths.stageDir)
    if (!attempt.isCompromised()) {
      await attempt.heldHandle!.close()
      attempt.heldHandle = undefined
      await rm(files.held, { force: true }).catch((error) => {
        throw Object.assign(markPublishedError(error), { cleanupOnly: true })
      })
    } else {
      await releaseHeldHandle(attempt)
    }
  } catch (error) {
    await releaseHeldHandle(attempt)
    throw markPublishedError(error)
  }
}

export async function cleanUpAttempt(attempt: CredentialSwitchAttempt): Promise<void> {
  if (attempt.heldHandle) {
    await releaseHeldHandle(attempt)
  }
  // Never unlink `<id>.tmp` while an unpublished `<id>.held` may remain for pre-publish recovery.
  const keepTempForPrePublishRecovery =
    attempt.heldCreated &&
    !attempt.published &&
    (attempt.isCompromised() || (await lstatOrNull(attempt.files.held).catch(() => ({}))) !== null)
  if (!attempt.tempConsumed && !keepTempForPrePublishRecovery) {
    await rm(attempt.files.temp, { force: true }).catch(() => {})
  }
}
