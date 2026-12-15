import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { openDirectory } from '../../../../shared/open-directory'
import { isCanonicalPathContained, LOOSE_FILE_CONCURRENCY } from './task-folder-symlink'

/** Links a loose anchor entry into a TaskFolder root; unprivileged Windows falls back to an NTFS hardlink for files (#60833). */
async function linkLooseFile(sourcePath: string, targetPath: string): Promise<void> {
  try {
    await fs.symlink(sourcePath, targetPath, 'file')
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) {
      throw error
    }
    const sourceStat = await fs.stat(sourcePath)
    if (!sourceStat.isFile()) {
      throw error
    }
    await fs.link(sourcePath, targetPath)
  }
}

async function realDirectory(dir: string): Promise<boolean> {
  return (await fs.lstat(dir)).isDirectory() && (await fs.realpath(dir)) === dir
}

const SUBTREE_LIMIT = 4096

// Collect before linking so a large dependency tree is skipped as a unit.
async function looseFiles(
  root: string,
  taskRoot: string,
  budget: { remaining: number }
): Promise<string[]> {
  if (isCanonicalPathContained(taskRoot, root) || isCanonicalPathContained(root, taskRoot)) {
    return []
  }
  const floor = Math.max(0, budget.remaining - SUBTREE_LIMIT)
  const files: string[] = []
  const pending = [root]
  for (const dir of pending) {
    budget.remaining -= 1
    if (budget.remaining < floor || !(await realDirectory(dir))) {
      return []
    }
    const entries: Dirent[] = []
    for await (const entry of await openDirectory(dir, { bufferSize: 128 })) {
      budget.remaining -= 1
      if (budget.remaining < floor) {
        return []
      }
      entries.push(entry)
    }
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()))
    if (
      names.has('.git') ||
      names.has('.orca-task-folder.json') ||
      (names.has('head') && names.has('refs') && names.has('objects'))
    ) {
      continue
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && entry.name.toLowerCase() !== '.orca') {
        pending.push(file)
      } else if (entry.isFile()) {
        files.push(file)
      }
    }
  }
  return files
}

export async function linkLooseFiles(
  sourceRoot: string,
  taskRoot: string,
  memberPaths: Set<string>
): Promise<string[]> {
  const taskPath = await fs.realpath(taskRoot)
  const sourcePath = await fs.realpath(sourceRoot)
  const parents = new Set<string>()
  for (const memberPath of memberPaths) {
    let parent = path.posix.dirname(memberPath)
    while (parent !== '.' && !parents.has(parent)) {
      parents.add(parent)
      parent = path.posix.dirname(parent)
    }
  }
  // Leave room for smaller siblings after an oversized dependency tree.
  const budget = { remaining: 2 * SUBTREE_LIMIT }
  const candidates: string[] = []
  async function visit(relativeDir: string): Promise<void> {
    const sourceDir = path.join(sourcePath, relativeDir)
    if (!(await realDirectory(sourceDir).catch(() => false))) {
      return
    }
    const entries = await fs.readdir(sourceDir, { withFileTypes: true }).catch(() => [])
    if (entries.some((entry) => entry.name.toLowerCase() === '.git')) {
      return
    }
    for (const entry of entries) {
      const relativePath = path.posix.join(relativeDir, entry.name)
      const source = path.join(sourceDir, entry.name)
      const target = path.join(taskPath, relativePath)
      if (entry.isDirectory() && parents.has(relativePath)) {
        const stat = await fs.lstat(target).catch(() => null)
        if (stat?.isDirectory()) {
          await visit(relativePath)
        }
      }
      if (
        memberPaths.has(relativePath) ||
        parents.has(relativePath) ||
        ['.orca-task-folder.json', '.orca'].includes(entry.name.toLowerCase())
      ) {
        continue
      }
      try {
        if (entry.isFile()) {
          candidates.push(relativePath)
        } else if (
          entry.isDirectory() &&
          budget.remaining > 0 &&
          !(await fs.lstat(target).catch(() => null))
        ) {
          const files = await looseFiles(source, taskPath, budget)
          if (!files.length) {
            continue
          }
          // Real directories keep deletes and new files local to the task.
          await fs.mkdir(target)
          const created = new Set([target])
          for (const file of files) {
            const relative = path.relative(sourcePath, file)
            const dest = path.join(taskPath, relative)
            const dirs: string[] = []
            for (let dir = path.dirname(dest); !created.has(dir); dir = path.dirname(dir)) {
              dirs.push(dir)
            }
            for (const dir of dirs.toReversed()) {
              await fs.mkdir(dir)
              created.add(dir)
            }
            candidates.push(relative.split(path.sep).join('/'))
          }
        }
      } catch {
        // Loose files are optional and must never replace a checkout.
      }
    }
  }
  await visit('')

  // Share only in-flight destination checks. Later writes must detect parent swaps.
  const checking = new Map<string, Promise<boolean>>()
  const linked = await mapWithConcurrency(candidates, LOOSE_FILE_CONCURRENCY, async (relative) => {
    const source = path.join(sourcePath, relative)
    const target = path.join(taskPath, relative)
    const parent = path.dirname(target)
    try {
      if (!(await fs.lstat(source)).isFile() || (await fs.realpath(source)) !== source) {
        return false
      }
      let check = checking.get(parent)
      if (!check) {
        check = realDirectory(parent).finally(() => checking.delete(parent))
        checking.set(parent, check)
      }
      if (!(await check)) {
        return false
      }
      await linkLooseFile(source, target)
      return true
    } catch {
      return false
    }
  })
  return candidates.filter((_, index) => linked[index])
}
