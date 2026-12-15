import fs from 'node:fs/promises'
import path from 'node:path'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  isCanonicalPathContained,
  linkLooseFile,
  type TaskFolderRootIdentity
} from './task-folder-symlink'

async function realDirectory(dir: string): Promise<boolean> {
  return (await fs.lstat(dir)).isDirectory() && (await fs.realpath(dir)) === dir
}

export type LooseFileRollback = {
  target: string
  source?: string
  dev: bigint
  ino: bigint
  ctimeNs: bigint
}

async function recordEntry(
  items: LooseFileRollback[],
  target: string,
  source?: string
): Promise<void> {
  const { dev, ino, ctimeNs } = await fs.lstat(target, { bigint: true })
  items.push({ target, source, dev, ino, ctimeNs })
}

export async function rollbackLooseFiles(
  root: TaskFolderRootIdentity,
  items: readonly LooseFileRollback[]
): Promise<void> {
  // Link destinations use the real path, even where the task's parent is an alias.
  const identity = { ...root, rootPath: root.canonicalRoot }
  for (const item of items.toReversed()) {
    try {
      const { target, source } = item
      if (!(await assertPathContainedWithoutIntermediateSymlinks(identity, target))) {
        continue
      }
      const stat = await fs.lstat(target, { bigint: true })
      if (!stat.ino || stat.dev !== item.dev || stat.ino !== item.ino) {
        continue
      }
      if (!source) {
        if (stat.isDirectory()) {
          await fs.rmdir(target)
        }
        continue
      }
      if (stat.ctimeNs !== item.ctimeNs) {
        continue
      }
      if (stat.isSymbolicLink()) {
        if ((await fs.readlink(target)) === source) {
          await fs.unlink(target)
        }
      } else if (stat.isFile() && stat.nlink > 1n) {
        // Windows may have created a hardlink. A user replacement or the only copy must survive.
        const original = await fs.lstat(source, { bigint: true })
        if (original.dev === stat.dev && original.ino === stat.ino) {
          await fs.unlink(target)
        }
      }
    } catch {
      // One changed or missing entry must not prevent cleanup of the others.
    }
  }
}

async function linkRegularFile(
  source: string,
  target: string,
  rollbacks: LooseFileRollback[]
): Promise<void> {
  if (
    !(await fs.lstat(source)).isFile() ||
    (await fs.realpath(source)) !== source ||
    !(await realDirectory(path.dirname(target)))
  ) {
    throw new Error('Loose file or destination changed during task creation')
  }
  await linkLooseFile(source, target)
  await recordEntry(rollbacks, target, source)
}

// Collect before linking so a large dependency tree is skipped as a unit.
async function looseFiles(root: string, taskRoot: string): Promise<string[]> {
  if (isCanonicalPathContained(taskRoot, root) || isCanonicalPathContained(root, taskRoot)) {
    return []
  }
  const files: string[] = []
  const pending = [root]
  let remaining = 4096
  for (const dir of pending) {
    if (!(await realDirectory(dir))) {
      return []
    }
    const entries = await fs.readdir(dir, { withFileTypes: true })
    remaining -= entries.length + 1
    if (remaining < 0) {
      return []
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
  memberPaths: Set<string>,
  rollbacks: LooseFileRollback[]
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
  const linked: string[] = []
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
          await linkRegularFile(source, target, rollbacks)
          linked.push(relativePath)
        } else if (entry.isDirectory() && !(await fs.lstat(target).catch(() => null))) {
          const files = await looseFiles(source, taskPath)
          if (!files.length) {
            continue
          }
          // Real directories keep deletes and new files local to the task.
          await fs.mkdir(target)
          await recordEntry(rollbacks, target)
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
              await recordEntry(rollbacks, dir)
              created.add(dir)
            }
            await linkRegularFile(file, dest, rollbacks)
            linked.push(relative.split(path.sep).join('/'))
          }
        }
      } catch {
        // Loose files are optional and must never replace a checkout.
      }
    }
  }
  await visit('')
  return linked
}
