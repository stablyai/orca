import { constants as fsConstants } from 'node:fs'
import { open, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readCommitBlob, type CommitTreeEntry } from './git-checkpoint-commit-attributes-io'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { toHostFsPath } from './git-checkpoint-path-containment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '../../../shared/errors/errno-code'

export const MAX_CORE_ATTRIBUTES_BYTES = 16 * 1024 * 1024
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
    if (isDefinitiveAbsence(error)) {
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
    if (isDefinitiveAbsence(error) || hasErrorCode(error, 'EISDIR')) {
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

export async function writeCommitAttributesBlob(input: {
  topTarget: CheckpointGitTarget
  entry: CommitTreeEntry
  wslDistro: string | undefined
  checkpointCoreAttrsPath: string
  exemptPaths: Set<string>
}): Promise<{ gitArgs: readonly string[]; exemptPaths: ReadonlySet<string> }> {
  const size = Number(input.entry.rawSize)
  if (!Number.isFinite(size) || size < 0 || size > MAX_CORE_ATTRIBUTES_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: checkpoint core.attributesFile exceeds ${MAX_CORE_ATTRIBUTES_BYTES} bytes.`
    )
  }
  const blob = await readCommitBlob(
    input.topTarget,
    input.entry.oid,
    input.wslDistro,
    MAX_CORE_ATTRIBUTES_BYTES
  )
  await writeFile(toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro), blob, {
    mode: 0o600
  })
  input.exemptPaths.add(input.entry.path)
  return {
    gitArgs: ['-c', `core.attributesFile=${input.checkpointCoreAttrsPath}`],
    exemptPaths: input.exemptPaths
  }
}

/** Allocate private per-restore scratch index and attributes snapshot paths with paired host-aware cleanup. */
export function createRestoreScratchPaths(
  baseDir: string,
  token: string,
  wslDistro: string | undefined
): {
  tempIndex: string
  liveAttrsIndex: string
  liveCoreAttrsPath: string
  checkpointCoreAttrsPath: string
  checkoutDir: string
  cleanup: () => Promise<void>
} {
  const makePath = (name: string) =>
    wslDistro ? `/tmp/${name}-${token}` : path.join(baseDir, `${name}-${token}`)
  const tempIndex = makePath('orca-restore-index')
  const liveAttrsIndex = makePath('orca-restore-attrs')
  const liveCoreAttrsPath = makePath('orca-restore-core-attrs')
  const checkpointCoreAttrsPath = makePath('orca-restore-ckpt-core-attrs')
  const checkoutDir = makePath('orca-restore-checkout')
  const cleanup = async () => {
    const host = (filePath: string) => toHostFsPath(filePath, wslDistro)
    const files = [
      ...[tempIndex, liveAttrsIndex].flatMap((p) => [host(p), `${host(p)}.lock`]),
      host(liveCoreAttrsPath),
      host(checkpointCoreAttrsPath),
      host(checkoutDir)
    ]
    await Promise.all(
      files.map((file) => rm(file, { recursive: true, force: true }).catch(() => {}))
    )
  }
  return {
    tempIndex,
    liveAttrsIndex,
    liveCoreAttrsPath,
    checkpointCoreAttrsPath,
    checkoutDir,
    cleanup
  }
}
