import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'

type SkillFolder = readonly [dest: readonly string[], source: readonly string[]]
type SkillTree = { dirs: Set<string>; files: Map<string, Buffer> }

const MAX_SKILL_DEPTH = 6
const MAX_SKILL_ENTRIES = 256
const MAX_SKILL_FILE_BYTES = 256 * 1024
const MAX_SKILL_TOTAL_BYTES = 4 * 1024 * 1024

const copying = new Map<string, Promise<void>>()

async function readPrivateSkillFile(filePath: string, maxBytes: number): Promise<Buffer | null> {
  if (process.platform === 'win32') {
    const st = await lstat(filePath).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) {
      return null
    }
  }
  const flags = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(windowsFsPath(filePath), flags).catch(() => null)
  if (!handle) {
    return null
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > maxBytes) {
      return null
    }
    return await readLocalFileBounded(handle, maxBytes, stats.size)
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function collectSkillTree(rootDir: string): Promise<SkillTree> {
  const out: SkillTree = { dirs: new Set(), files: new Map() }
  const budget = { entries: 0, bytes: 0 }
  const walk = async (dir: string, relDir: string, depth: number): Promise<void> => {
    if (depth > MAX_SKILL_DEPTH || budget.entries >= MAX_SKILL_ENTRIES) {
      return
    }
    const entries = (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (budget.entries >= MAX_SKILL_ENTRIES) {
        break
      }
      if (
        entry.isSymbolicLink() ||
        entry.name === '.' ||
        entry.name === '..' ||
        entry.name.includes('/') ||
        entry.name.includes('\\')
      ) {
        continue
      }
      const src = join(dir, entry.name)
      const rel = relDir ? join(relDir, entry.name) : entry.name
      if (entry.isDirectory()) {
        const st = await lstat(src).catch(() => null)
        if (!st || st.isSymbolicLink() || !st.isDirectory()) {
          continue
        }
        budget.entries += 1
        out.dirs.add(rel)
        if (depth < MAX_SKILL_DEPTH) {
          await walk(src, rel, depth + 1)
        }
      } else if (entry.isFile()) {
        const limit = Math.min(MAX_SKILL_FILE_BYTES, MAX_SKILL_TOTAL_BYTES - budget.bytes)
        const content = limit > 0 ? await readPrivateSkillFile(src, limit) : null
        if (!content) {
          continue
        }
        budget.entries += 1
        budget.bytes += content.length
        out.files.set(rel, content)
      }
    }
  }
  await walk(rootDir, '', 0)
  return out
}

async function pruneSkillDest(rootDir: string, tree: SkillTree, relDir = ''): Promise<void> {
  const dir = relDir ? join(rootDir, relDir) : rootDir
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    const rel = relDir ? join(relDir, entry.name) : entry.name
    const st = await lstat(path).catch(() => null)
    if (!st) {
      continue
    }
    if (st.isSymbolicLink()) {
      await unlink(path).catch(() => undefined)
    } else if (st.isDirectory()) {
      await (tree.dirs.has(rel)
        ? pruneSkillDest(rootDir, tree, rel)
        : rm(path, { recursive: true, force: true }))
    } else if (!tree.files.has(rel)) {
      await unlink(path).catch(() => undefined)
    }
  }
}

async function removePrivateSkillDest(
  destRoot: string,
  destSegments: readonly string[]
): Promise<void> {
  const parent = await openPinnedSubdirectory(destRoot, destSegments.slice(0, -1), {
    create: false,
    rejectLinks: true
  }).catch(() => null)
  if (!parent) {
    return
  }
  try {
    const target = join(parent.dirPath, destSegments.at(-1)!)
    const st = await lstat(target).catch(() => null)
    if (!st) {
      return
    }
    await parent.assertStillContained()
    await (st.isSymbolicLink() || !st.isDirectory()
      ? unlink(target)
      : rm(target, { recursive: true, force: true }))
  } finally {
    await parent.close()
  }
}

async function syncPrivateSkillFolder(
  destRoot: string,
  destSegments: readonly string[],
  sourceRoot: string,
  sourceSegments: readonly string[]
): Promise<void> {
  const rootStat = await lstat(sourceRoot).catch(() => null)
  const sourcePin =
    rootStat && !rootStat.isSymbolicLink() && rootStat.isDirectory()
      ? await openPinnedSubdirectory(sourceRoot, sourceSegments, {
          create: false,
          rejectLinks: true
        }).catch(() => null)
      : null
  if (!sourcePin) {
    return removePrivateSkillDest(destRoot, destSegments)
  }
  let tree: SkillTree
  try {
    tree = await collectSkillTree(sourcePin.dirPath)
    await sourcePin.assertStillContained()
  } finally {
    await sourcePin.close()
  }
  const parent = await openPinnedSubdirectory(destRoot, destSegments.slice(0, -1), {
    create: true,
    rejectLinks: true
  })
  if (!parent) {
    return
  }
  try {
    const leaf = join(parent.dirPath, destSegments.at(-1)!)
    const existing = await lstat(leaf).catch(() => null)
    if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
      await unlink(leaf)
    }
  } finally {
    await parent.close()
  }
  const destPin = await openPinnedSubdirectory(destRoot, destSegments, {
    create: true,
    rejectLinks: true
  })
  if (!destPin) {
    return
  }
  try {
    await pruneSkillDest(destPin.dirPath, tree)
    for (const rel of [...tree.dirs].sort((a, b) => a.length - b.length)) {
      await mkdir(join(destPin.dirPath, rel), { recursive: true, mode: 0o700 })
    }
    for (const [rel, content] of tree.files) {
      const target = join(destPin.dirPath, rel)
      const st = await lstat(target).catch(() => null)
      if (st?.isFile() && st.nlink === 1 && st.size === content.length) {
        if ((await readPrivateSkillFile(target, content.length))?.equals(content)) {
          continue
        }
      } else if (st?.isDirectory()) {
        await rm(target, { recursive: true, force: true })
      }
      const temp = join(dirname(target), `.skill.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
      await rename(temp, target).catch(async (error: unknown) => {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      })
    }
    await destPin.assertStillContained()
  } finally {
    await destPin.close()
  }
}

/** Stages bounded, symlink-rejecting private copies of user skill directories into `destHome`
 *  without creating writable links to `sourceGeminiDir`. Never fails the launch. */
export function copyAntigravityUserSkills(
  destHome: string,
  sourceGeminiDir: string,
  folders: readonly SkillFolder[]
): Promise<void> {
  const run = (copying.get(destHome) ?? Promise.resolve()).then(async () => {
    for (const [destSegments, sourceSegments] of folders) {
      await syncPrivateSkillFolder(destHome, destSegments, sourceGeminiDir, sourceSegments).catch(
        (error: unknown) => {
          console.warn(
            '[antigravity] user skills not copied into the private home:',
            join(destHome, ...destSegments),
            error
          )
        }
      )
    }
  })
  copying.set(destHome, run)
  void run.then(() => {
    if (copying.get(destHome) === run) {
      copying.delete(destHome)
    }
  })
  return run
}
