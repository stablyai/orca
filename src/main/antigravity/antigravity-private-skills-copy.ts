import { constants, type Dirent } from 'node:fs'
import { lstat, open, opendir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'
import {
  MAX_SKILL_DEPTH,
  MAX_SKILL_FILE_BYTES,
  removePrivateSkillDest,
  syncPrivateSkillDest,
  type FileReadResult,
  type SkillTree
} from './antigravity-private-skills-dest'

type SkillFolder = readonly [dest: readonly string[], source: readonly string[]]
type SyncJob = { sourceGeminiDir: string; folders: readonly SkillFolder[] }
type Pending = {
  job: SyncJob
  promise: Promise<void>
  resolve: () => void
  reject: (e: unknown) => void
}

export const MAX_SKILL_VISITED_ENTRIES = 256
export const MAX_SKILL_TOTAL_BYTES = 4 * 1024 * 1024

const syncSlots = new Map<string, { pending: Pending | null }>()

async function readPrivateSkillFile(filePath: string, remaining: number): Promise<FileReadResult> {
  if (remaining <= 0) {
    return { kind: 'total-cap' }
  }
  if (process.platform === 'win32') {
    const st = await lstat(filePath).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_SKILL_FILE_BYTES) {
      return { kind: 'skip' }
    }
    if (st.size > remaining) {
      return { kind: 'total-cap' }
    }
  }
  const handle = await open(
    windowsFsPath(filePath),
    LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
  ).catch(() => null)
  if (!handle) {
    return { kind: 'skip' }
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > MAX_SKILL_FILE_BYTES) {
      return { kind: 'skip' }
    }
    if (stats.size > remaining) {
      return { kind: 'total-cap' }
    }
    const maxBytes = Math.min(MAX_SKILL_FILE_BYTES, remaining)
    return { kind: 'ok', content: await readLocalFileBounded(handle, maxBytes, stats.size) }
  } catch {
    return { kind: 'skip' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function collectSkillTree(rootDir: string): Promise<SkillTree> {
  const out: SkillTree = { dirs: new Set(), files: new Map(), truncated: false }
  const budget = { visited: 0, bytes: 0 }
  const walk = async (dir: string, relDir: string, depth: number): Promise<void> => {
    if (depth > MAX_SKILL_DEPTH || budget.visited >= MAX_SKILL_VISITED_ENTRIES) {
      out.truncated = true
      return
    }
    const handle = await opendir(dir).catch(() => null)
    if (!handle) {
      return
    }
    const batch: Dirent[] = []
    try {
      while (true) {
        const entry = await handle.read().catch(() => null)
        if (!entry) {
          break
        }
        if (budget.visited >= MAX_SKILL_VISITED_ENTRIES) {
          out.truncated = true
          break
        }
        budget.visited += 1
        batch.push(entry)
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
    batch.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of batch) {
      const bad =
        entry.isSymbolicLink() ||
        entry.name === '.' ||
        entry.name === '..' ||
        entry.name.includes('/') ||
        entry.name.includes('\\')
      if (bad) {
        continue
      }
      const src = join(dir, entry.name)
      const rel = relDir ? join(relDir, entry.name) : entry.name
      if (entry.isDirectory()) {
        if (depth >= MAX_SKILL_DEPTH) {
          out.truncated = true
          continue
        }
        const st = await lstat(src).catch(() => null)
        if (!st || st.isSymbolicLink() || !st.isDirectory()) {
          continue
        }
        out.dirs.add(rel)
        await walk(src, rel, depth + 1)
      } else if (entry.isFile()) {
        const read = await readPrivateSkillFile(src, MAX_SKILL_TOTAL_BYTES - budget.bytes)
        if (read.kind === 'total-cap') {
          out.truncated = true
        } else if (read.kind === 'ok') {
          budget.bytes += read.content.length
          out.files.set(rel, read.content)
        }
      }
    }
  }
  await walk(rootDir, '', 0)
  return out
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
  } catch {
    return await removePrivateSkillDest(destRoot, destSegments)
  } finally {
    await sourcePin.close()
  }
  await syncPrivateSkillDest(destRoot, destSegments, tree, readPrivateSkillFile)
}

function createPending(job: SyncJob): Pending {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  return { job, promise, resolve, reject }
}

/** Stages bounded, symlink-rejecting private copies of user skill directories into `destHome`
 *  without writable links to `sourceGeminiDir`. Coalesces concurrent same-home syncs and fails
 *  closed if an unverified private destination cannot be quarantined or replaced. */
export function copyAntigravityUserSkills(
  destHome: string,
  sourceGeminiDir: string,
  folders: readonly SkillFolder[]
): Promise<void> {
  const key = resolve(destHome)
  const job: SyncJob = { sourceGeminiDir, folders }
  const existing = syncSlots.get(key)
  if (existing) {
    existing.pending = existing.pending ? { ...existing.pending, job } : createPending(job)
    return existing.pending.promise
  }
  let current = createPending(job)
  const slot: { pending: Pending | null } = { pending: null }
  syncSlots.set(key, slot)
  void (async () => {
    try {
      while (true) {
        let firstError: unknown
        for (const [destSegs, srcSegs] of current.job.folders) {
          try {
            await syncPrivateSkillFolder(destHome, destSegs, current.job.sourceGeminiDir, srcSegs)
          } catch (error) {
            firstError ??= error
          }
        }
        if (firstError === undefined) {
          current.resolve()
        } else {
          current.reject(firstError)
        }
        if (!slot.pending) {
          break
        }
        current = slot.pending
        slot.pending = null
      }
    } finally {
      if (syncSlots.get(key) === slot) {
        syncSlots.delete(key)
      }
    }
  })()
  return current.promise
}
