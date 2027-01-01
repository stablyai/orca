import type { BigIntStats } from 'node:fs'
import { link, open, rm, type FileHandle } from 'node:fs/promises'
import { bestEffortFsyncDirectory } from '#shared/secure-storage/secure-file-async-write'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { withCredentialSwitchLock } from './native-file-credential-lock'
import { reconcileStaleStageUnlocked } from './native-file-credential-recovery'
import {
  ANTIGRAVITY_CREDENTIAL_CONFLICT,
  credentialStagePaths,
  decodeUtf8CredentialBytes,
  ensurePrivateStageDir,
  lstatBigIntOrNull,
  lstatOrNull,
  newAttemptStageFiles,
  readPrivateHandleBounded
} from './native-file-credential-stage'
import {
  POSIX_CREATE_PRIVATE_FLAGS,
  cleanUpAttempt,
  discardHeldFile,
  holdLiveFile,
  openHeldFileForCheck,
  publishFirstCredential,
  publishOverHeldFile,
  putBackUnexpectedFile,
  yieldToNewLiveFile,
  type CredentialSwitchAttempt,
  type HeldFileStamp
} from './native-file-credential-switch-attempt'
import { enterActiveCredentialSwitch } from './native-file-credential-switch-wait'

const HARD_LINK_UNSUPPORTED =
  'Antigravity cannot update its credential file safely on a filesystem without hard links.'
function isPrivateEmptyFile(stats: BigIntStats | null): boolean {
  return !!stats?.isFile() && stats.size === 0n && (stats.mode & 0o077n) === 0n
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
    const attempt: CredentialSwitchAttempt = {
      path,
      paths,
      files: newAttemptStageFiles(paths),
      expected,
      readRaw,
      parseCredential,
      isCompromised,
      beforeWrite,
      heldHandle: undefined,
      priorMode: null,
      heldCreated: false,
      published: false,
      tempConsumed: false
    }
    const leaveSwitch = enterActiveCredentialSwitch(path)
    try {
      const { temp, probe } = attempt.files
      await stageAndProbeTempFile(temp, probe, path, contents, expected, readRaw)
      if (isCompromised()) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      if (expected === null && !isPrivateEmptyFile(await lstatBigIntOrNull(path))) {
        await publishFirstCredential(attempt)
        return
      }
      // Persist `<id>.tmp` in `stageDir` before displacing `path` so power loss never leaves `.held` without `.tmp`.
      await bestEffortFsyncDirectory(paths.stageDir)
      await holdLiveFile(attempt)
      await bestEffortFsyncDirectory(paths.stageDir)
      let heldStamp: HeldFileStamp | undefined
      try {
        const held = await openHeldFileForCheck(attempt)
        if (held) {
          // Read here, not in the helper: no wait may lie between this read and putting the file back.
          const stamp = await held.stat({ bigint: true })
          const bytes = await readPrivateHandleBounded(held, Number(stamp.size))
          heldStamp = decodeUtf8CredentialBytes(bytes) === (expected ?? '') ? stamp : undefined
        }
      } catch {
        // An unreadable held file counts as not the expected one.
      }
      if (!heldStamp) {
        return await putBackUnexpectedFile(attempt)
      }
      if (await lstatOrNull(path)) {
        return await yieldToNewLiveFile(attempt, heldStamp)
      }
      await publishOverHeldFile(attempt)
      await discardHeldFile(attempt, heldStamp)
    } finally {
      leaveSwitch()
      await cleanUpAttempt(attempt)
    }
  })
}
