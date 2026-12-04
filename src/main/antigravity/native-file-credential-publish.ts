import { constants } from 'node:fs'
import { chmod, link, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { bestEffortFsyncDirectory } from '../../shared/secure-storage/secure-file-async-write'
import { isHardLinkUnsupported } from '../filesystem/hard-link-unsupported-error'
import type { AntigravityNativeCredential } from './native-credential-codec'
import {
  reconcileStaleStageUnlocked,
  restoreHeldViaRollback
} from './native-file-credential-recovery'
import {
  archiveWithoutOverwrite,
  linkFileWithoutOverwrite,
  restoreHeldWithoutOverwrite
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

async function restoreAfterPublishError(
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
  parseCredential: (raw: string) => AntigravityNativeCredential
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
    const { temp, probe, held, rollback } = newAttemptStageFiles(paths)
    let heldHandle: FileHandle | undefined
    const leaveSwitch = enterActiveCredentialSwitch(path)
    try {
      await stageAndProbeTempFile(temp, probe, path, contents, expected, readRaw)
      if (isCompromised()) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      if (expected === null) {
        if (!(await linkFileWithoutOverwrite(temp, path))) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        try {
          await bestEffortFsyncDirectory(paths.dir)
          await rm(temp, { force: true })
        } catch (error) {
          throw markPublishedError(error)
        }
        return
      }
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
      let priorMode: number | null = null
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
          heldMatches = decodeUtf8CredentialBytes(bytes) === expected
        }
      } catch {
        heldMatches = false
      }
      const releaseHeldHandle = async (restoreMode: boolean): Promise<void> => {
        if (restoreMode && priorMode !== null) {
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
        await restoreHeldViaRollback(
          held,
          rollback,
          paths,
          path,
          readRaw,
          parseCredential,
          isCompromised
        )
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      let published = false
      try {
        if (isCompromised()) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        await rename(held, rollback)
        await bestEffortFsyncDirectory(paths.stageDir)
        if (isCompromised()) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        published = await linkFileWithoutOverwrite(temp, path)
      } catch (error) {
        await releaseHeldHandle(true)
        await restoreAfterPublishError(
          held,
          rollback,
          paths,
          path,
          priorMode,
          readRaw,
          parseCredential,
          isCompromised
        )
        throw error
      }
      if (!published) {
        await releaseHeldHandle(true)
        if (await readValidLiveCredential(path, readRaw, parseCredential)) {
          await bestEffortFsyncDirectory(paths.dir)
          if (!isCompromised()) {
            await rm(rollback, { force: true })
          }
        }
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      try {
        await bestEffortFsyncDirectory(paths.dir)
        const metaAfter = await heldHandle!.stat({ bigint: true })
        const displacedMutated =
          metaBefore !== undefined &&
          (metaAfter.size !== metaBefore.size || metaAfter.mtimeNs !== metaBefore.mtimeNs)
        if (displacedMutated) {
          await releaseHeldHandle(true)
          if (!isCompromised()) {
            await archiveWithoutOverwrite(rollback, paths, 'conflict')
          }
          await rm(temp, { force: true })
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
        await heldHandle!.close()
        heldHandle = undefined
        if (!isCompromised()) {
          await rm(rollback, { force: true })
        }
        await rm(temp, { force: true })
      } catch (error) {
        throw markPublishedError(error)
      }
    } finally {
      leaveSwitch()
      await heldHandle?.close().catch(() => {})
      await rm(temp, { force: true }).catch(() => {})
    }
  })
}
