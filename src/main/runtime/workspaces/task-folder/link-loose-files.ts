import fs from 'node:fs/promises'
import path from 'node:path'
import { isCanonicalPathContained, linkLooseFile } from './task-folder-symlink'

async function realDirectory(dir: string): Promise<boolean> {
  return (await fs.lstat(dir)).isDirectory() && (await fs.realpath(dir)) === dir
}

async function linkRegularFile(source: string, target: string): Promise<void> {
  if (
    !(await fs.lstat(source)).isFile() ||
    (await fs.realpath(source)) !== source ||
    !(await realDirectory(path.dirname(target)))
  ) {
    throw new Error('Loose file or destination changed during task creation')
  }
  await linkLooseFile(source, target)
}

export function excludesLooseFiles(entries: readonly { name: string }[]): boolean {
  const names = new Set(entries.map((entry) => entry.name.toLowerCase()))
  return (
    names.has('.git') ||
    names.has('.orca-task-folder.json') ||
    (names.has('head') && names.has('refs') && names.has('objects'))
  )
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
    if (excludesLooseFiles(entries)) {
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
): Promise<{ linkedRootEntries: string[]; failure?: 'cross-device' | 'other' }> {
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
  const linkedRootEntries: string[] = []
  const crossDriveDirs = new Set<string>()
  let failure: 'cross-device' | 'other' | undefined
  function recordFailure(error: unknown, sourceDir: string): void {
    if (
      process.platform === 'win32' &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'EXDEV'
    ) {
      // Hardlinks cannot cross volumes. Retry only in a different directory.
      crossDriveDirs.add(sourceDir)
      failure = 'cross-device'
    } else {
      failure ??= 'other'
    }
  }

  async function linkDirectory(source: string, target: string): Promise<void> {
    const files = await looseFiles(source, taskPath)
    if (!files.length) {
      return
    }
    // Real directories keep deletes and new files local to the task.
    const created = new Map<string, { dev: bigint; ino: bigint }>()
    async function create(dir: string): Promise<void> {
      await fs.mkdir(dir)
      const { dev, ino } = await fs.lstat(dir, { bigint: true })
      created.set(dir, { dev, ino })
    }
    await create(target)
    let incomplete = false
    for (const file of files) {
      const sourceDir = path.dirname(file)
      if (crossDriveDirs.has(sourceDir)) {
        continue
      }
      const relative = path.relative(sourcePath, file)
      const dest = path.join(taskPath, relative)
      try {
        const dirs: string[] = []
        for (let dir = path.dirname(dest); !created.has(dir); dir = path.dirname(dir)) {
          dirs.push(dir)
        }
        for (const dir of dirs.toReversed()) {
          await create(dir)
        }
        await linkRegularFile(file, dest)
        linkedRootEntries.push(relative.split(path.sep).join('/'))
      } catch (error) {
        incomplete = true
        recordFailure(error, sourceDir)
      }
    }
    if (!incomplete) {
      return
    }
    // Keep replacements and any concurrent writes when pruning empty directories.
    for (const [dir, identity] of [...created].toReversed()) {
      const stat = await fs.lstat(dir, { bigint: true }).catch(() => null)
      if (
        stat?.isDirectory() &&
        stat.ino !== 0n &&
        stat.ino === identity.ino &&
        stat.dev === identity.dev &&
        (await fs.realpath(dir).catch(() => null)) === dir
      ) {
        await fs.rmdir(dir).catch(() => undefined)
      }
    }
  }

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
        if (entry.isFile() && !crossDriveDirs.has(sourceDir)) {
          await linkRegularFile(source, target)
          linkedRootEntries.push(relativePath)
        } else if (entry.isDirectory() && !(await fs.lstat(target).catch(() => null))) {
          await linkDirectory(source, target)
        }
      } catch (error) {
        recordFailure(error, sourceDir)
      }
    }
  }
  await visit('')
  return { linkedRootEntries, failure }
}
