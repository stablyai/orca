// Containment-checked streaming copy of a bot skill tree into a staging directory.
import { createHash, type Hash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../../shared/bots/sharing/bot-package'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { verifyRealAgentSkillsDir, type DirIdentity } from './bot-skill-copy-staging-guard'
import {
  finalizeTreeStat,
  readSortedDirectoryNames,
  recordFileStat,
  sameSkillPath,
  SKILL_COPY_IO_CHUNK_BYTES,
  SKILL_COPY_LIMITS,
  type SkillCopyLimits,
  type TreeStatFingerprint,
  type WalkCounters
} from './bot-skill-copy-tree'

export type CopiedSkillTreeResult =
  | {
      status: 'ok'
      digest: string
      destStat: TreeStatFingerprint | undefined
      sourceStat: TreeStatFingerprint
      stagedDirIdentity: DirIdentity
      totalBytes: number
    }
  | { status: 'limit' }
  | { status: 'failed' }

async function copyFileVerifiedStreaming(args: {
  srcPath: string
  destPath: string
  relPath: string
  entryStat: BigIntStats
  platform: NodeJS.Platform
  buffer: Buffer
  contentHash: Hash
  maxFileBytes: number
  remainingTotalBytes: number
}): Promise<
  | {
      status: 'ok'
      sourceStat: BigIntStats
      destStat: BigIntStats
      destStatBound: boolean
      bytesCopied: number
    }
  | { status: 'limit' }
  | { status: 'failed' }
> {
  const { srcPath, destPath, relPath, entryStat, platform, buffer, contentHash } = args
  if (!entryStat.isFile()) {
    return { status: 'failed' }
  }
  const input = await open(srcPath, 'r')
  try {
    const opened = await input.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== entryStat.dev || opened.ino !== entryStat.ino) {
      return { status: 'failed' }
    }
    if (opened.size > BigInt(args.maxFileBytes)) {
      return { status: 'limit' }
    }
    const expectedSize = Number(opened.size)
    if (expectedSize > args.remainingTotalBytes) {
      return { status: 'limit' }
    }
    if (!sameSkillPath(await realpath(srcPath).catch(() => null), srcPath, platform)) {
      return { status: 'failed' }
    }
    contentHash.update(`F\0${relPath}\0${expectedSize}\0`)
    // Ensure owner-writable so later cleanup on Windows never fails on copied read-only files.
    const output = await open(destPath, 'wx', (Number(opened.mode) | 0o200) & 0o777)
    let copied = 0
    let writtenStat: BigIntStats | null = null
    try {
      for (;;) {
        const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
        if (bytesRead === 0) {
          break
        }
        copied += bytesRead
        if (copied > expectedSize) {
          return { status: 'failed' }
        }
        contentHash.update(buffer.subarray(0, bytesRead))
        let offset = 0
        while (offset < bytesRead) {
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset)
          if (bytesWritten <= 0) {
            return { status: 'failed' }
          }
          offset += bytesWritten
        }
      }
      if (copied !== expectedSize) {
        return { status: 'failed' }
      }
      writtenStat = await output.stat({ bigint: true })
    } finally {
      await output.close()
    }
    contentHash.update('\0')
    // Bind post-close lstat to the exact descriptor we wrote; abort if identity or size drifted.
    const afterClose = await lstat(destPath, { bigint: true }).catch(() => null)
    if (
      !writtenStat ||
      !afterClose?.isFile() ||
      afterClose.dev !== writtenStat.dev ||
      afterClose.ino !== writtenStat.ino ||
      afterClose.size !== writtenStat.size
    ) {
      return { status: 'failed' }
    }
    const destStatBound =
      afterClose.mtimeNs === writtenStat.mtimeNs &&
      afterClose.ctimeNs === writtenStat.ctimeNs &&
      afterClose.mode === writtenStat.mode
    return {
      status: 'ok',
      sourceStat: opened,
      destStat: afterClose,
      destStatBound,
      bytesCopied: copied
    }
  } finally {
    await input.close()
  }
}

/** Copies a real skill tree inside `home/skills/<entry>` into `destination`, streaming the
 *  staged SHA-256 digest and descriptor-bound stat fingerprints while re-verifying containment. */
export async function copySkillTreeContained(args: {
  home: string
  realHome: string
  agentSkillsDir: string
  agentSkillsDirIdentity: DirIdentity
  entry: string
  source: string
  destination: string
  platform: NodeJS.Platform
  limits?: SkillCopyLimits
}): Promise<CopiedSkillTreeResult> {
  const { home, realHome, agentSkillsDir, agentSkillsDirIdentity, entry, source, destination } =
    args
  const { platform } = args
  const limits = args.limits ?? SKILL_COPY_LIMITS
  if (
    (await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER, entry])) !== 'real' ||
    !(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, agentSkillsDirIdentity))
  ) {
    return { status: 'failed' }
  }
  const visitedDirs: { path: string; dev: bigint; ino: bigint }[] = []
  const contentHash = createHash('sha256')
  const sourceStatHash = createHash('sha256')
  const destStatHash = createHash('sha256')
  const counters: WalkCounters = { entryCount: 0, fileCount: 0, totalBytes: 0 }
  const buffer = Buffer.allocUnsafe(SKILL_COPY_IO_CHUNK_BYTES)
  let sourceMaxTsNs = 0n
  let destMaxTsNs = 0n
  let destStatBound = true
  let stagedDirIdentity: DirIdentity | null = null

  const walk = async (
    srcDir: string,
    destDir: string,
    relPrefix: string,
    depth: number
  ): Promise<'ok' | 'limit' | 'failed'> => {
    if (depth > limits.maximumDepth) {
      return 'limit'
    }
    const dirStat = await lstat(srcDir, { bigint: true }).catch(() => null)
    const dirReal = dirStat?.isDirectory() ? await realpath(srcDir).catch(() => null) : null
    if (
      !dirStat?.isDirectory() ||
      dirStat.isSymbolicLink() ||
      !sameSkillPath(dirReal, srcDir, platform)
    ) {
      return 'failed'
    }
    visitedDirs.push({ path: srcDir, dev: dirStat.dev, ino: dirStat.ino })
    // Non-recursive mkdir refuses pre-existing files, dirs, or symlinks at every staged level.
    await mkdir(destDir)
    if (depth === 0) {
      const created = await lstat(destDir, { bigint: true }).catch(() => null)
      if (!created?.isDirectory() || created.isSymbolicLink()) {
        return 'failed'
      }
      stagedDirIdentity = { dev: created.dev, ino: created.ino }
    }
    const listing = await readSortedDirectoryNames(srcDir, counters, limits)
    if (listing.status !== 'ok') {
      return listing.status === 'limit' ? 'limit' : 'failed'
    }
    for (const name of listing.names) {
      const srcPath = join(srcDir, name)
      const entryStat = await lstat(srcPath, { bigint: true }).catch(() => null)
      if (!entryStat) {
        return 'failed'
      }
      if (entryStat.isSymbolicLink()) {
        continue
      }
      const relPath = relPrefix ? `${relPrefix}/${name}` : name
      const destPath = join(destDir, name)
      if (entryStat.isDirectory()) {
        contentHash.update(`D\0${relPath}\0`)
        sourceStatHash.update(`D\0${relPath}\0`)
        destStatHash.update(`D\0${relPath}\0`)
        const child = await walk(srcPath, destPath, relPath, depth + 1)
        if (child !== 'ok') {
          return child
        }
      } else if (entryStat.isFile()) {
        counters.fileCount += 1
        if (
          counters.fileCount > limits.maximumFiles ||
          entryStat.size > BigInt(limits.maximumSingleFileBytes) ||
          counters.totalBytes + Number(entryStat.size) > limits.maximumTotalBytes
        ) {
          return 'limit'
        }
        const copied = await copyFileVerifiedStreaming({
          srcPath,
          destPath,
          relPath,
          entryStat,
          platform,
          buffer,
          contentHash,
          maxFileBytes: limits.maximumSingleFileBytes,
          remainingTotalBytes: limits.maximumTotalBytes - counters.totalBytes
        }).catch(() => ({ status: 'failed' as const }))
        if (copied.status !== 'ok') {
          return copied.status
        }
        counters.totalBytes += copied.bytesCopied
        sourceMaxTsNs = recordFileStat(sourceStatHash, relPath, copied.sourceStat, sourceMaxTsNs)
        destMaxTsNs = recordFileStat(destStatHash, relPath, copied.destStat, destMaxTsNs)
        if (!copied.destStatBound) {
          destStatBound = false
        }
      }
    }
    return 'ok'
  }

  const walkOutcome = await walk(source, destination, '', 0)
  if (walkOutcome !== 'ok' || !stagedDirIdentity) {
    return { status: walkOutcome === 'limit' ? 'limit' : 'failed' }
  }
  if (
    (await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER, entry])) !== 'real' ||
    !(await verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, agentSkillsDirIdentity))
  ) {
    return { status: 'failed' }
  }
  for (const dir of visitedDirs) {
    const after = await lstat(dir.path, { bigint: true }).catch(() => null)
    if (
      !after?.isDirectory() ||
      after.isSymbolicLink() ||
      after.dev !== dir.dev ||
      after.ino !== dir.ino
    ) {
      return { status: 'failed' }
    }
  }
  return {
    status: 'ok',
    digest: contentHash.digest('hex'),
    sourceStat: finalizeTreeStat(sourceStatHash, counters, sourceMaxTsNs),
    destStat: destStatBound ? finalizeTreeStat(destStatHash, counters, destMaxTsNs) : undefined,
    stagedDirIdentity,
    totalBytes: counters.totalBytes
  }
}
