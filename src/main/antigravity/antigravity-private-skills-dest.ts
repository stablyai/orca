import { randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  opendir,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'

export type SkillTree = { dirs: Set<string>; files: Map<string, Buffer>; truncated: boolean }
export type FileReadResult = { kind: 'ok'; content: Buffer } | { kind: 'skip' | 'total-cap' }
export type SkillFileReader = (filePath: string, maxBytes: number) => Promise<FileReadResult>

export const MAX_SKILL_DEPTH = 6
export const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_DEST_CLEANUP_ENTRIES = 256

class DestOverflowError extends Error {}

const errCode = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const isMissing = (e: unknown) => errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR'
const isAccess = (e: unknown) => errCode(e) === 'EACCES' || errCode(e) === 'EPERM'
const ignoreMissing = (e: unknown): null => {
  if (isMissing(e)) {
    return null
  }
  throw e
}

async function retryChmod<T>(dir: string, repair: boolean, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (repair && process.platform !== 'win32' && isAccess(error)) {
      const st = await lstat(dir).catch(ignoreMissing)
      if (st && !st.isSymbolicLink() && st.isDirectory()) {
        await chmod(dir, 0o700)
        return await fn()
      }
    }
    throw error
  }
}

async function visitDestDir(
  dir: string,
  budget: { visited: number },
  depth: number,
  allowMissing: boolean,
  repair: boolean,
  onEntry: (name: string) => Promise<void>
): Promise<boolean> {
  if (depth > MAX_SKILL_DEPTH) {
    throw new DestOverflowError()
  }
  return retryChmod(dir, repair, async () => {
    const handle = await (allowMissing ? opendir(dir).catch(ignoreMissing) : opendir(dir))
    if (!handle) {
      return false
    }
    try {
      while (true) {
        const entry = await (allowMissing ? handle.read().catch(ignoreMissing) : handle.read())
        if (!entry) {
          return true
        }
        if (budget.visited >= MAX_DEST_CLEANUP_ENTRIES) {
          throw new DestOverflowError()
        }
        budget.visited += 1
        await onEntry(entry.name)
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
  })
}

async function removeDirBounded(
  dir: string,
  budget: { visited: number },
  depth: number,
  repair = false
): Promise<void> {
  const opened = await visitDestDir(dir, budget, depth, true, repair, async (name) => {
    const child = join(dir, name)
    const st = await lstat(child).catch(ignoreMissing)
    if (!st) {
      return
    }
    await (!st.isSymbolicLink() && st.isDirectory()
      ? removeDirBounded(child, budget, depth + 1, repair)
      : retryChmod(dir, repair, () => unlink(child)).catch(ignoreMissing))
  })
  if (opened) {
    await rmdir(dir).catch(ignoreMissing)
  }
}

async function pruneSkillDest(
  root: string,
  tree: SkillTree,
  budget: { visited: number },
  relDir = '',
  depth = 0
): Promise<void> {
  const dir = relDir ? join(root, relDir) : root
  await visitDestDir(dir, budget, depth, depth > 0, false, async (name) => {
    const path = join(dir, name)
    const rel = relDir ? join(relDir, name) : name
    const st = await lstat(path).catch(ignoreMissing)
    if (!st) {
      return
    }
    if (st.isSymbolicLink()) {
      await unlink(path).catch(ignoreMissing)
    } else if (st.isDirectory()) {
      await (tree.dirs.has(rel)
        ? pruneSkillDest(root, tree, budget, rel, depth + 1)
        : removeDirBounded(path, budget, depth + 1))
    } else if (!tree.files.has(rel)) {
      await unlink(path).catch(ignoreMissing)
    }
  })
}

async function withDestParent(
  destRoot: string,
  segments: readonly string[],
  create: boolean,
  run: (parentDir: string, leaf: string, check: () => Promise<void>) => Promise<void>
): Promise<void> {
  const parent = await openPinnedSubdirectory(destRoot, segments.slice(0, -1), {
    create,
    rejectLinks: true
  }).catch((error: unknown) => (create ? Promise.reject(error) : ignoreMissing(error)))
  if (!parent) {
    if (create) {
      throw new Error(`Could not open private skills parent: ${join(destRoot, ...segments)}`)
    }
    return
  }
  try {
    await run(parent.dirPath, segments.at(-1)!, parent.assertStillContained)
  } finally {
    await parent.close()
  }
}

async function withTargetDir(
  parentDir: string,
  leaf: string,
  check: () => Promise<void>,
  onDir: (target: string) => Promise<void>
): Promise<void> {
  const target = join(parentDir, leaf)
  const st = await lstat(target).catch(ignoreMissing)
  if (!st) {
    return
  }
  await check()
  await (st.isSymbolicLink() || !st.isDirectory()
    ? unlink(target).catch(ignoreMissing)
    : onDir(target))
}

async function quarantineInParent(
  parentDir: string,
  leaf: string,
  check: () => Promise<void>,
  cleanup: boolean
): Promise<void> {
  await withTargetDir(parentDir, leaf, check, async (target) => {
    const quarantine = join(parentDir, `.${leaf}.quarantine.${process.pid}.${randomUUID()}`)
    await rename(target, quarantine)
    if (cleanup) {
      await removeDirBounded(quarantine, { visited: 0 }, 0, true).catch(() => undefined)
    }
  })
}

export function removePrivateSkillDest(
  destRoot: string,
  segments: readonly string[]
): Promise<void> {
  return withDestParent(destRoot, segments, false, (parentDir, leaf, check) =>
    withTargetDir(parentDir, leaf, check, async (target) => {
      try {
        await removeDirBounded(target, { visited: 0 }, 0)
      } catch (error) {
        await quarantineInParent(parentDir, leaf, check, !(error instanceof DestOverflowError))
      }
    })
  )
}

async function writeAndSyncDest(
  destRoot: string,
  segments: readonly string[],
  tree: SkillTree,
  readFile: SkillFileReader,
  skipPrune: boolean
): Promise<void> {
  await withDestParent(destRoot, segments, true, async (parentDir, leaf) => {
    const st = await lstat(join(parentDir, leaf)).catch(ignoreMissing)
    if (st && (st.isSymbolicLink() || !st.isDirectory())) {
      await unlink(join(parentDir, leaf)).catch(ignoreMissing)
    }
  })
  const pin = await openPinnedSubdirectory(destRoot, segments, { create: true, rejectLinks: true })
  if (!pin) {
    throw new Error(`Could not open private skills destination: ${join(destRoot, ...segments)}`)
  }
  try {
    const budget = { visited: 0 }
    if (!skipPrune && !tree.truncated) {
      await pruneSkillDest(pin.dirPath, tree, budget)
    }
    for (const rel of [...tree.dirs].sort((a, b) => a.length - b.length)) {
      const dir = join(pin.dirPath, rel)
      const st = await lstat(dir).catch(ignoreMissing)
      if (st && (st.isSymbolicLink() || !st.isDirectory())) {
        await unlink(dir)
      }
      if (!st || st.isSymbolicLink() || !st.isDirectory()) {
        await mkdir(dir, { recursive: true, mode: 0o700 })
      }
    }
    for (const [rel, content] of tree.files) {
      const target = join(pin.dirPath, rel)
      const st = await lstat(target).catch(ignoreMissing)
      if (st?.isFile() && st.nlink === 1 && st.size === content.length) {
        const existing = await readFile(target, content.length)
        if (existing.kind === 'ok' && existing.content.equals(content)) {
          continue
        }
      } else if (st && !st.isSymbolicLink() && st.isDirectory()) {
        await removeDirBounded(target, budget, rel.split(/[\\/]/).length)
      }
      const temp = join(dirname(target), `.skill.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
      await rename(temp, target).catch(async (error: unknown) => {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      })
    }
    await pin.assertStillContained()
  } finally {
    await pin.close()
  }
}

export async function syncPrivateSkillDest(
  destRoot: string,
  segments: readonly string[],
  tree: SkillTree,
  readFile: SkillFileReader
): Promise<void> {
  const quarantine = (cleanup: boolean) =>
    withDestParent(destRoot, segments, false, (dir, leaf, check) =>
      quarantineInParent(dir, leaf, check, cleanup)
    )
  try {
    await writeAndSyncDest(destRoot, segments, tree, readFile, false)
  } catch (error) {
    await quarantine(!(error instanceof DestOverflowError))
    try {
      await writeAndSyncDest(destRoot, segments, tree, readFile, true)
    } catch (rebuildError) {
      await quarantine(true).catch(() => undefined)
      throw rebuildError
    }
  }
}
