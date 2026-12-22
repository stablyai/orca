import { constants, type Dirent } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { openDirectory } from '../../shared/open-directory'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'
import * as dest from './antigravity-private-skills-dest'

type SkillFolder = readonly [dest: readonly string[], source: readonly string[]]
type SyncJob = { sourceGeminiDir: string; folders: readonly SkillFolder[] }
type Pending = { job: SyncJob } & PromiseWithResolvers<void>

export const MAX_SKILL_VISITED_ENTRIES = 256
export const MAX_SKILL_TOTAL_BYTES = 4 * 1024 * 1024
const syncSlots = new Map<string, { pending: Pending | null }>()
const badName = (n: string) => n === '.' || n === '..' || n.includes('/') || n.includes('\\')
const rejectKind = (ok: boolean, size: number, rem: number): 'skip' | 'total-cap' | null =>
  !ok || size > dest.MAX_SKILL_FILE_BYTES ? 'skip' : size > rem ? 'total-cap' : null

async function readPrivateSkillFile(filePath: string, rem: number): Promise<dest.FileReadResult> {
  if (rem <= 0) {
    return { kind: 'total-cap' }
  }
  if (process.platform === 'win32') {
    const st = await lstat(filePath).catch(() => null)
    const rej = rejectKind(Boolean(st && !st.isSymbolicLink() && st.isFile()), st?.size ?? 0, rem)
    if (rej) {
      return { kind: rej }
    }
  }
  const flags = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(windowsFsPath(filePath), flags).catch(() => null)
  if (!handle) {
    return { kind: 'skip' }
  }
  try {
    const st = await handle.stat()
    const rej = rejectKind(st.isFile(), st.size, rem)
    if (rej) {
      return { kind: rej }
    }
    const max = Math.min(dest.MAX_SKILL_FILE_BYTES, rem)
    return { kind: 'ok', content: await readLocalFileBounded(handle, max, st.size) }
  } catch {
    return { kind: 'skip' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function collectSkillTree(rootDir: string): Promise<dest.SkillTree> {
  const out: dest.SkillTree = { dirs: new Set(), files: new Map(), truncated: false }
  const budget = { visited: 0, bytes: 0 }
  const onErr = (e: unknown): null => ((out.truncated ||= !dest.isMissing(e)), null)
  const walk = async (dir: string, relDir: string, depth: number): Promise<void> => {
    if (depth > dest.MAX_SKILL_DEPTH || budget.visited >= MAX_SKILL_VISITED_ENTRIES) {
      out.truncated = true
      return
    }
    const handle = await openDirectory(dir).catch(onErr)
    if (!handle) {
      return
    }
    const batch: Dirent[] = []
    try {
      for (let e = await handle.read().catch(onErr); e; e = await handle.read().catch(onErr)) {
        if (budget.visited >= MAX_SKILL_VISITED_ENTRIES) {
          out.truncated = true
          break
        }
        budget.visited += 1
        batch.push(e)
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
    for (const entry of batch.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink() || badName(entry.name)) {
        continue
      }
      const [src, rel] = [join(dir, entry.name), relDir ? join(relDir, entry.name) : entry.name]
      if (entry.isDirectory()) {
        if (depth >= dest.MAX_SKILL_DEPTH) {
          out.truncated = true
          continue
        }
        const st = await lstat(src).catch(onErr)
        if (st && !st.isSymbolicLink() && st.isDirectory()) {
          out.dirs.add(rel)
          await walk(src, rel, depth + 1)
        }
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
  destSegs: readonly string[],
  sourceRoot: string,
  srcSegs: readonly string[]
): Promise<void> {
  const rootStat = await lstat(sourceRoot).catch(() => null)
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return dest.removePrivateSkillDest(destRoot, destSegs)
  }
  let denied = false
  const opts = { create: false, rejectLinks: true }
  const pin = await openPinnedSubdirectory(sourceRoot, srcSegs, opts).catch(
    (e: unknown) => ((denied = dest.isAccess(e)), null)
  )
  if (denied) {
    const empty: dest.SkillTree = { dirs: new Set(), files: new Map(), truncated: true }
    return dest.syncPrivateSkillDest(destRoot, destSegs, empty, readPrivateSkillFile)
  }
  if (!pin) {
    return dest.removePrivateSkillDest(destRoot, destSegs)
  }
  let tree: dest.SkillTree
  try {
    tree = await collectSkillTree(pin.dirPath)
    await pin.assertStillContained()
  } catch {
    return await dest.removePrivateSkillDest(destRoot, destSegs)
  } finally {
    await pin.close()
  }
  await dest.syncPrivateSkillDest(destRoot, destSegs, tree, readPrivateSkillFile)
}

export function copyAntigravityUserSkills(
  destHome: string,
  sourceGeminiDir: string,
  folders: readonly SkillFolder[]
): Promise<void> {
  const key = resolve(destHome)
  const job: SyncJob = { sourceGeminiDir, folders }
  const existing = syncSlots.get(key)
  if (existing) {
    existing.pending = existing.pending
      ? { ...existing.pending, job }
      : { job, ...Promise.withResolvers<void>() }
    return existing.pending.promise
  }
  let current: Pending = { job, ...Promise.withResolvers<void>() }
  const slot: { pending: Pending | null } = { pending: null }
  syncSlots.set(key, slot)
  void (async () => {
    try {
      while (true) {
        let firstError: unknown
        for (const [dSegs, sSegs] of current.job.folders) {
          await syncPrivateSkillFolder(destHome, dSegs, current.job.sourceGeminiDir, sSegs).catch(
            (e: unknown) => {
              firstError ??= e
            }
          )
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
