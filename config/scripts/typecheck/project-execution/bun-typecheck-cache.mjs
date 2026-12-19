import { runProcessSync } from '@orca/process-host'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync } from 'node:fs'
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
      // Each worktree must be able to update its copy independently.
      copyFileSync(source, cacheFile, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    }
  } catch {
    // A missing or unavailable seed just costs a cold check.
  }
}

export function bunIncrementalArgs(config, root, threads, cwd = root) {
  const directory = join(bunTypecheckCacheParent(root), readPinnedBunVersion(root))
  const project = relative(root, resolve(root, config)).replaceAll(/[\\/]/g, '-')
  const stem = join(directory, `${project}-${threads}`)
  mkdirSync(directory, { recursive: true })
  // Bun inserts .bun-check before the build info extension.
  seedFromPrimaryWorktree(root, `${stem}.bun-check.tsbuildinfo`)
  return ['--incremental', '--tsBuildInfoFile', relative(cwd, `${stem}.tsbuildinfo`)]
}
