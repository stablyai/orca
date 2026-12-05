import { constants as fsConstants } from 'node:fs'
import { open, rm, stat, writeFile } from 'node:fs/promises'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { fsErrorCode, isAbsentFsError } from './git-checkpoint-attributes-guard'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { toHostFsPath } from './git-checkpoint-path-containment'

const MAX_CORE_ATTRIBUTES_BYTES = 16 * 1024 * 1024
const COPY_CHUNK_BYTES = 64 * 1024

function assertRegularAttrFile(
  info: { isFile: () => boolean; size: number | bigint },
  hostPath: string
) {
  if (!info.isFile()) {
    throw new Error(
      `Cannot restore checkpoint: core.attributesFile is not a regular file: ${hostPath}`
    )
  }
  if (Number(info.size) > MAX_CORE_ATTRIBUTES_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
    )
  }
}

async function writeAllBytes(
  dst: Awaited<ReturnType<typeof open>>,
  buf: Buffer,
  length: number
): Promise<void> {
  let offset = 0
  while (offset < length) {
    const { bytesWritten } = await dst.write(buf, offset, length - offset)
    if (bytesWritten <= 0) {
      throw new Error('Short write while snapshotting core.attributesFile.')
    }
    offset += bytesWritten
  }
}

/** Copy a bounded regular attributes file atomically-checked against in-place modification during copy. */
export async function copyBoundedCoreAttributes(
  hostSourcePath: string,
  hostDestPath: string
): Promise<boolean> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(hostSourcePath)
  } catch (error) {
    if (isAbsentFsError(error)) {
      return false
    }
    throw error
  }
  // Treat directories and character devices (e.g. /dev/null) as empty attributes files like Git does.
  if (info.isDirectory() || info.isCharacterDevice()) {
    return false
  }
  assertRegularAttrFile(info, hostSourcePath)
  let src: Awaited<ReturnType<typeof open>>
  try {
    src = await open(hostSourcePath, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0))
  } catch (error) {
    if (isAbsentFsError(error) || fsErrorCode(error) === 'EISDIR') {
      return false
    }
    throw error
  }
  let dst: Awaited<ReturnType<typeof open>> | null = null
  try {
    const before = await src.stat({ bigint: true })
    if (before.isDirectory() || before.isCharacterDevice()) {
      return false
    }
    assertRegularAttrFile(before, hostSourcePath)
    dst = await open(
      hostDestPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC,
      0o600
    )
    const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
    let totalBytes = 0
    for (;;) {
      const { bytesRead } = await src.read(buf, 0, COPY_CHUNK_BYTES, null)
      if (bytesRead === 0) {
        break
      }
      totalBytes += bytesRead
      if (totalBytes > MAX_CORE_ATTRIBUTES_BYTES) {
        throw new Error(
          `Cannot restore checkpoint: core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
        )
      }
      await writeAllBytes(dst, buf, bytesRead)
    }
    const after = await src.stat({ bigint: true })
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs ||
      BigInt(totalBytes) !== after.size
    ) {
      throw new Error(
        `Cannot restore checkpoint: core.attributesFile changed during snapshot: ${hostSourcePath}`
      )
    }
    return true
  } catch (error) {
    await dst?.close().catch(() => {})
    dst = null
    await rm(hostDestPath, { force: true }).catch(() => {})
    throw error
  } finally {
    await Promise.all([dst?.close().catch(() => {}), src.close().catch(() => {})])
  }
}

/** Resolve extra `-c core.attributesFile=...` to union into checkpoint-side tracked filtering so reverse transitions cannot overwrite LFS payloads while never loosening live LFS protection. */
export async function prepareCheckpointCoreAttributesArgs(input: {
  topTarget: CheckpointGitTarget
  commitOid: string
  coreAttrsRelFromTop: string | null
  inExtraWorktree: boolean
  longPaths: readonly string[]
  wslDistro: string | undefined
  checkpointCoreAttrsPath: string
  liveAttrsGitArgs: readonly string[]
}): Promise<readonly string[]> {
  if (!input.coreAttrsRelFromTop) {
    return input.inExtraWorktree ? input.liveAttrsGitArgs : []
  }
  const lsResult = await runCheckpointGit(
    input.topTarget,
    [
      '--literal-pathspecs',
      ...input.longPaths,
      'ls-tree',
      '-l',
      '-z',
      input.commitOid,
      '--',
      input.coreAttrsRelFromTop
    ],
    { allowNonZeroExit: true }
  )
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  const record = lsResult.stdout.split('\0').find((entry) => entry.length > 0)
  const tab = record ? record.indexOf('\t') : -1
  if (!record || tab === -1) {
    return []
  }
  const [mode = '', type = '', oid = '', rawSize = ''] = record.slice(0, tab).trim().split(/\s+/)
  if (
    (mode !== '100644' && mode !== '100755') ||
    type !== 'blob' ||
    !/^[0-9a-f]{40,64}$/.test(oid)
  ) {
    return []
  }
  const size = Number(rawSize)
  if (!Number.isFinite(size) || size < 0 || size > MAX_CORE_ATTRIBUTES_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: checkpoint core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
    )
  }
  const blob = await gitExecFileAsyncBuffer(['cat-file', 'blob', oid], {
    cwd: input.topTarget.cwd,
    ...(input.wslDistro ? { wslDistro: input.wslDistro } : {}),
    ...(input.topTarget.signal ? { signal: input.topTarget.signal } : {}),
    ...(input.topTarget.timeoutMs !== undefined ? { timeout: input.topTarget.timeoutMs } : {}),
    maxBuffer: MAX_CORE_ATTRIBUTES_BYTES + 1024,
    admissionTier: 'interactive'
  })
  await writeFile(toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro), blob.stdout, {
    mode: 0o600
  })
  return ['-c', `core.attributesFile=${input.checkpointCoreAttrsPath}`]
}
