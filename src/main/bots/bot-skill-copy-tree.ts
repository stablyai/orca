// Symlink-safe, containment-checked tree hashing and copying for Orca-managed bot skill copies.
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '../../shared/bots/bot-package'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'

export const MAX_SKILL_COPY_DEPTH = 32
const IO_CHUNK_BYTES = 64 * 1024

export type DigestTreeResult =
  | { status: 'ok'; digest: string }
  | { status: 'invalid' }
  | { status: 'unreadable' }

export function compareCodeUnits(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1
}

export function normalizeSkillEntryKey(entry: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? entry.toLowerCase() : entry
}

export function sameSkillPath(
  left: string | null,
  right: string,
  platform: NodeJS.Platform
): boolean {
  if (left === null) {
    return false
  }
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

export function relativeWithinSkillFolder(
  parent: string,
  child: string,
  platform: NodeJS.Platform
): string | null {
  if (sameSkillPath(child, parent, platform)) {
    return ''
  }
  const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`
  const matches =
    platform === 'win32'
      ? child.toLowerCase().startsWith(prefix.toLowerCase())
      : child.startsWith(prefix)
  return matches ? child.slice(prefix.length) : null
}

/** Checks `lstat`, distinguishing confirmed absence from unreadable permission/lock errors. */
export async function inspectPathState(
  path: string
): Promise<
  | { state: 'present'; stat: Awaited<ReturnType<typeof lstat>> }
  | { state: 'missing' }
  | { state: 'unreadable' }
> {
  try {
    return { state: 'present', stat: await lstat(path) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { state: 'missing' } : { state: 'unreadable' }
  }
}

async function hashFileInto(
  hash: ReturnType<typeof createHash>,
  filePath: string,
  signal?: AbortSignal
): Promise<void> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(IO_CHUNK_BYTES)
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) {
        break
      }
      hash.update(buffer.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
}

/** Deterministic SHA-256 of every real file and folder under `root`. No plain file is skipped, so
 *  any user-added file changes the digest and blocks destructive refresh/prune. */
export async function digestSkillTree(
  root: string,
  options: { allowSkippedLinks: boolean; signal?: AbortSignal }
): Promise<DigestTreeResult> {
  const hash = createHash('sha256')
  const walk = async (
    dir: string,
    relPrefix: string,
    depth: number
  ): Promise<'ok' | 'invalid' | 'unreadable'> => {
    options.signal?.throwIfAborted()
    if (depth > MAX_SKILL_COPY_DEPTH) {
      return 'invalid'
    }
    let names: string[]
    try {
      names = (await readdir(dir)).sort(compareCodeUnits)
    } catch {
      return 'unreadable'
    }
    for (const name of names) {
      options.signal?.throwIfAborted()
      const fullPath = join(dir, name)
      const entryStat = await lstat(fullPath).catch(() => null)
      if (!entryStat) {
        return 'unreadable'
      }
      const relPath = relPrefix ? `${relPrefix}/${name}` : name
      if (entryStat.isSymbolicLink()) {
        if (!options.allowSkippedLinks) {
          return 'invalid'
        }
        continue
      }
      if (entryStat.isDirectory()) {
        hash.update(`D\0${relPath}\0`)
        const child = await walk(fullPath, relPath, depth + 1)
        if (child !== 'ok') {
          return child
        }
      } else if (entryStat.isFile()) {
        hash.update(`F\0${relPath}\0${entryStat.size}\0`)
        try {
          await hashFileInto(hash, fullPath, options.signal)
        } catch (error) {
          if (options.signal?.aborted) {
            throw error
          }
          return 'unreadable'
        }
        hash.update('\0')
      } else if (!options.allowSkippedLinks) {
        return 'invalid'
      }
    }
    return 'ok'
  }
  const outcome = await walk(root, '', 0)
  return outcome === 'ok' ? { status: 'ok', digest: hash.digest('hex') } : { status: outcome }
}

async function copyFileVerified(
  srcPath: string,
  destPath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  const before = await lstat(srcPath, { bigint: true }).catch(() => null)
  if (!before?.isFile()) {
    return false
  }
  const input = await open(srcPath, 'r')
  try {
    const opened = await input.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      return false
    }
    if (!sameSkillPath(await realpath(srcPath).catch(() => null), srcPath, platform)) {
      return false
    }
    // Ensure owner-writable so later cleanup on Windows never fails on copied read-only files.
    const output = await open(destPath, 'wx', (Number(before.mode) | 0o200) & 0o777)
    try {
      const buffer = Buffer.allocUnsafe(IO_CHUNK_BYTES)
      for (;;) {
        const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
        if (bytesRead === 0) {
          break
        }
        let offset = 0
        while (offset < bytesRead) {
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset)
          if (bytesWritten <= 0) {
            return false
          }
          offset += bytesWritten
        }
      }
      return true
    } finally {
      await output.close()
    }
  } finally {
    await input.close()
  }
}

/** Copies a real skill tree inside `home/skills/<entry>` into `destination`, tracking and
 *  re-verifying every visited directory's identity so swapped junctions cannot smuggle files. */
export async function copySkillTreeContained(args: {
  home: string
  realHome: string
  entry: string
  source: string
  destination: string
  platform: NodeJS.Platform
}): Promise<boolean> {
  const { home, realHome, entry, source, destination, platform } = args
  if ((await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER, entry])) !== 'real') {
    return false
  }
  const visitedDirs: { path: string; dev: bigint; ino: bigint }[] = []
  const walk = async (srcDir: string, destDir: string, depth: number): Promise<boolean> => {
    if (depth > MAX_SKILL_COPY_DEPTH) {
      return false
    }
    const dirStat = await lstat(srcDir, { bigint: true }).catch(() => null)
    const dirReal = dirStat?.isDirectory() ? await realpath(srcDir).catch(() => null) : null
    if (
      !dirStat?.isDirectory() ||
      dirStat.isSymbolicLink() ||
      !sameSkillPath(dirReal, srcDir, platform)
    ) {
      return false
    }
    visitedDirs.push({ path: srcDir, dev: dirStat.dev, ino: dirStat.ino })
    await mkdir(destDir, { recursive: true })
    const names = (await readdir(srcDir)).sort(compareCodeUnits)
    for (const name of names) {
      const srcPath = join(srcDir, name)
      const entryStat = await lstat(srcPath).catch(() => null)
      if (!entryStat) {
        return false
      }
      if (entryStat.isSymbolicLink()) {
        continue
      }
      const destPath = join(destDir, name)
      if (entryStat.isDirectory()) {
        if (!(await walk(srcPath, destPath, depth + 1))) {
          return false
        }
      } else if (entryStat.isFile()) {
        if (!(await copyFileVerified(srcPath, destPath, platform))) {
          return false
        }
      }
    }
    return true
  }
  if (!(await walk(source, destination, 0))) {
    return false
  }
  if ((await realFolderUnderRoot(home, realHome, [BOT_OWN_SKILLS_FOLDER, entry])) !== 'real') {
    return false
  }
  for (const dir of visitedDirs) {
    const after = await lstat(dir.path, { bigint: true }).catch(() => null)
    if (
      !after?.isDirectory() ||
      after.isSymbolicLink() ||
      after.dev !== dir.dev ||
      after.ino !== dir.ino
    ) {
      return false
    }
  }
  return true
}
