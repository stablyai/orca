import { constants, type BigIntStats } from 'node:fs'
import { chmod, link, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { reconcileStaleStageUnlocked } from './native-file-credential-recovery'
import {
  archiveWithoutOverwrite,
  linkFileWithoutOverwrite,
  restoreHeldAtomic
} from './native-file-credential-archive'
import { withCredentialSwitchLock } from './native-file-credential-lock'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  RECOVERY_CONFLICT,
  credentialStagePaths,
  decodeUtf8CredentialBytes,
  ensurePrivateStageDir,
  lstatBigIntOrNull,
  lstatOrNull,
  markPublishedError,
  newAttemptStageFiles,
  readPrivateHandleBounded,
  readValidLiveCredential,
  type CredentialStagePaths
} from './native-file-credential-stage'
import { enterActiveCredentialSwitch } from './native-file-credential-switch-wait'

const HARD_LINK_UNSUPPORTED =
  'Antigravity cannot update its credential file safely on a filesystem without hard links.'
const POSIX_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const POSIX_CREATE_PRIVATE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)

function isPrivateEmptyFile(stats: BigIntStats | null): boolean {
  return !!stats?.isFile() && stats.size === 0n && (stats.mode & 0o077n) === 0n
}

async function restoreAfterPublishError(
  heldPath: string,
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
    if (!(await lstatOrNull(heldPath))) {
      return
    }
    if (priorMode !== null) {
      await chmod(heldPath, priorMode).catch(() => {})
    }
    await restoreHeldAtomic(heldPath, paths, targetPath, readRaw, parseCredential, isCompromised)
  } catch {}
}

async function stageAndProbeTempFile(
  tempPath: string,
  probePath: string,
  targetPath: string,
  contents: string,
  expected: string | null,
  readRaw: (file: string) => Promise<string | null>
): Promise<void> {
  let handle: FileHandle | undefined = await open(tempPath, POSIX_CREATE_PRIVATE_FLAGS, 0o600)
  try {
    try {
      await link(tempPath, probePath)
    } catch (error) {
      if (isHardLinkUnsupported(error)) {
        const current = await readRaw(targetPath).catch(() => undefined)
        throw new Error(
          current !== expected ? ANTIGRAVITY_CREDENTIAL_CONFLICT : HARD_LINK_UNSUPPORTED
        )
      }
      throw error
    } finally {
      await rm(probePath, { force: true }).catch(() => {})
    }
    await handle.writeFile(contents, 'utf8')
    await handle.chmod(0o600)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    handle = undefined
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  } finally {
    await handle?.close()
  }
}

export async function publishPosixCredentialFile(
  path: string,
  contents: string,
  expected: string | null,
  readRaw: (file: string) => Promise<string | null>,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  beforeWrite?: () => void | Promise<void>
): Promise<void> {
  const paths = credentialStagePaths(path)
  await ensurePrivateStageDir(paths.stageDir)
  await withCredentialSwitchLock(paths, async (isCompromised) => {
    const { recovered, liveCredential } = await reconcileStaleStageUnlocked(
      path,
      paths,
      readRaw,
      parseCredential,
      isCompromised,
      false
    )
    if (recovered && (liveCredential?.contents ?? null) !== expected) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    const { temp, probe, held } = newAttemptStageFiles(paths)
    let heldHandle: FileHandle | undefined
    let priorMode: number | null = null
    let heldCreated = false
    let published = false
    let tempConsumed = false
    const leaveSwitch = enterActiveCredentialSwitch(path)
    try {
      await stageAndProbeTempFile(temp, probe, path, contents, expected, readRaw)
      if (isCompromised()) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      if (expected === null && !isPrivateEmptyFile(await lstatBigIntOrNull(path))) {
        await beforeWrite?.()
        if (isCompromised() || !(await linkFileWithoutOverwrite(temp, path))) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        published = true
        try {
          await bestEffortFsyncDirectory(paths.dir)
          await rm(temp, { force: true })
          tempConsumed = true
        } catch (error) {
          throw markPublishedError(error)
        }
        return
      }
      // Persist `<id>.tmp` in `stageDir` before displacing `path` so power loss never leaves `.held` without `.tmp`.
      await bestEffortFsyncDirectory(paths.stageDir)
      // Refuse to displace a directory: pre-creating a regular sentinel makes POSIX rename(dir, file) fail atomically with ENOTDIR.
      const liveBeforeQuarantine = await lstatBigIntOrNull(path)
      if (!liveBeforeQuarantine || liveBeforeQuarantine.isDirectory() || isCompromised()) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      const sentinel = await open(held, POSIX_CREATE_PRIVATE_FLAGS, 0o600)
      await sentinel.close()
      try {
        if (isCompromised()) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        await rename(path, held)
        heldCreated = true
      } catch (error) {
        await rm(held, { force: true }).catch(() => {})
        const code = errnoCodeOrUnknown(error)
        if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        throw error
      }
      await bestEffortFsyncDirectory(paths.stageDir)
      let metaBefore: { size: bigint; mtimeNs: bigint } | undefined
      let heldMatches = false
      try {
        heldHandle = await open(held, POSIX_READ_FLAGS)
        const initial = await heldHandle.stat({ bigint: true })
        if (
          initial.isFile() &&
          initial.size <= BigInt(MAX_ANTIGRAVITY_CREDENTIAL_BYTES) &&
          (initial.mode & 0o077n) === 0n
        ) {
          if (initial.nlink === 1n && (initial.mode & 0o777n) === 0o600n) {
            await heldHandle.chmod(0o400)
            priorMode = 0o600
          }
          metaBefore = await heldHandle.stat({ bigint: true })
          const bytes = await readPrivateHandleBounded(heldHandle, Number(metaBefore.size))
          heldMatches = decodeUtf8CredentialBytes(bytes) === (expected ?? '')
        }
      } catch {
        heldMatches = false
      }
      const releaseHeldHandle = async (restoreMode: boolean): Promise<void> => {
        if (restoreMode && priorMode !== null && !isCompromised()) {
          await heldHandle?.chmod(priorMode).catch(() => {})
        }
        await heldHandle?.close().catch(() => {})
        heldHandle = undefined
      }
      if (!heldMatches) {
        await releaseHeldHandle(true)
        if ((await lstatBigIntOrNull(held))?.isDirectory()) {
          throw new Error(RECOVERY_CONFLICT)
        }
        await restoreHeldAtomic(held, paths, path, readRaw, parseCredential, isCompromised)
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      const hasDisplacedMutation = async (): Promise<boolean> => {
        const after = await heldHandle?.stat({ bigint: true })
        return after?.size !== metaBefore?.size || after?.mtimeNs !== metaBefore?.mtimeNs
      }
      if (await lstatOrNull(path)) {
        const validLive = await readValidLiveCredential(path, readRaw, parseCredential)
        const displacedMutated = await hasDisplacedMutation()
        if (validLive || (expected === null && !displacedMutated)) {
          await bestEffortFsyncDirectory(paths.dir)
          await releaseHeldHandle(true)
          if (!isCompromised()) {
            await (displacedMutated
              ? archiveWithoutOverwrite(held, paths, 'conflict')
              : rm(held, { force: true }))
            await bestEffortFsyncDirectory(paths.stageDir)
          }
        } else {
          await releaseHeldHandle(true)
        }
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      try {
        if (isCompromised()) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        if (beforeWrite || expected === null) {
          await beforeWrite?.()
          if (isCompromised() || !(await linkFileWithoutOverwrite(temp, path))) {
            throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
          }
          published = true
        } else {
          // Single atomic rename publishes B and deletes `<id>.tmp` together (Node lacks RENAME_NOREPLACE; lstat above guards the normal race).
          await rename(temp, path)
          published = true
          tempConsumed = true
        }
      } catch (error) {
        await releaseHeldHandle(true)
        await restoreAfterPublishError(
          held,
          paths,
          path,
          priorMode,
          readRaw,
          parseCredential,
          isCompromised
        )
        throw error
      }
      try {
        await bestEffortFsyncDirectory(paths.dir)
        if (await hasDisplacedMutation()) {
          await releaseHeldHandle(true)
          if (!isCompromised()) {
            await archiveWithoutOverwrite(held, paths, 'conflict')
            await bestEffortFsyncDirectory(paths.stageDir)
          }
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        if (!tempConsumed) {
          await rm(temp, { force: true }).catch(() => rm(temp, { force: true }))
          tempConsumed = true
        }
        await bestEffortFsyncDirectory(paths.stageDir)
        if (!isCompromised()) {
          await heldHandle!.close()
          heldHandle = undefined
          await rm(held, { force: true }).catch((error) => {
            throw Object.assign(markPublishedError(error), { cleanupOnly: true })
          })
        } else {
          await releaseHeldHandle(true)
        }
      } catch (error) {
        await releaseHeldHandle(true)
        throw markPublishedError(error)
      }
    } finally {
      leaveSwitch()
      if (heldHandle) {
        if (priorMode !== null && !isCompromised()) {
          await heldHandle.chmod(priorMode).catch(() => {})
        }
        await heldHandle.close().catch(() => {})
        heldHandle = undefined
      }
      // Never unlink `<id>.tmp` while an unpublished `<id>.held` may remain for pre-publish recovery.
      const keepTempForPrePublishRecovery =
        heldCreated &&
        !published &&
        (isCompromised() || (await lstatOrNull(held).catch(() => ({}))) !== null)
      if (!tempConsumed && !keepTempForPrePublishRecovery) {
        await rm(temp, { force: true }).catch(() => {})
      }
    }
  })
}
