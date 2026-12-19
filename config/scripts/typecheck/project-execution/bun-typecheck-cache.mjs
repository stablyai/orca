import { runProcessSync } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  utimesSync
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { readPinnedBunVersion } from '../../tool-invocation/pinned-bun-executable.mjs'

export function bunTypecheckCacheParent(root) {
  return join(root, '.cache', 'typecheck', 'bun')
}

const primaryRoots = new Map()

function primaryRoot(root) {
  if (!primaryRoots.has(root)) {
    const result = runProcessSync({
      program: 'git',
      args: ['rev-parse', '--git-common-dir'],
      cwd: root,
      timeoutMs: 2000,
      maxOutputBytes: 4096
    })
    const common = result.code === 0 && result.stdout && resolve(root, result.stdout.trimEnd())
    primaryRoots.set(root, common && basename(common) === '.git' ? dirname(common) : null)
  }
  return primaryRoots.get(root)
}

function seedFromPrimaryWorktree(root, cacheFile) {
  if (process.env.CI || existsSync(cacheFile)) {
    return
  }
  try {
    const primary = lstatSync(join(root, '.git')).isFile() && primaryRoot(root)
    if (!primary) {
      return
    }
    const source = join(primary, relative(root, cacheFile))
    if (lstatSync(source).isFile()) {
      // Publish a complete, independent copy only if another check hasn't won the race.
      const staging = `${cacheFile}.${randomUUID()}`
      copyFileSync(source, staging, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      try {
        linkSync(staging, cacheFile)
      } finally {
        unlinkSync(staging)
      }
    }
  } catch {
    // A missing or unavailable seed just costs a cold check.
  }
}

export function bunIncrementalArgs(config, root, threads, cwd = root) {
  const directory = join(bunTypecheckCacheParent(root), readPinnedBunVersion(root))
  const project = relative(root, resolve(root, config)).replaceAll(/[\\/]/g, '-')
  const stem = join(directory, `${project}-${threads}`)
  // Unchanged checks leave build info untouched. Refresh its age or recreate it after cleanup.
  try {
    const now = new Date()
    utimesSync(directory, now, now)
  } catch {
    mkdirSync(directory, { recursive: true })
  }
  // Bun inserts .bun-check before the build info extension.
  seedFromPrimaryWorktree(root, `${stem}.bun-check.tsbuildinfo`)
  return ['--incremental', '--tsBuildInfoFile', relative(cwd, `${stem}.tsbuildinfo`)]
}
