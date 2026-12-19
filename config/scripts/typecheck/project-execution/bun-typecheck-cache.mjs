import { runProcessSync } from '@orca/process-host'
import { createHash, hash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { readPinnedBunVersion } from '../../tool-invocation/pinned-bun-executable.mjs'

export function bunTypecheckCacheParent(root) {
  return join(root, '.cache', 'typecheck', 'bun')
}

const sharedRoots = new Map()
const maxAgeMs = 7 * 24 * 60 * 60 * 1000
const digestBytes = 32
const maxBytes = 64 * 1024 * 1024

function sharedRoot(root) {
  if (!sharedRoots.has(root)) {
    if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })) {
      return null
    }
    const result = runProcessSync({
      program: 'git',
      args: ['rev-parse', '--git-common-dir'],
      cwd: root,
      timeoutMs: 2000,
      maxOutputBytes: 4096
    })
    const common = result.code === 0 && result.stdout.trimEnd()
    const dir = common && basename(common) === '.git' ? realpathSync(resolve(root, common)) : null
    sharedRoots.set(root, dir)
  }
  return sharedRoots.get(root)
}

function inputKey({ root, config, cwd, version, file }) {
  const project = relative(root, resolve(root, config))
  const settings = [
    process.platform,
    process.arch,
    version,
    basename(file),
    project,
    relative(root, cwd)
  ]
  const inputs = createHash('sha256')
    .update(JSON.stringify(settings))
    .update(readFileSync(resolve(root, config)))
    .update(readFileSync(join(root, 'pnpm-lock.yaml')))
  if (project.startsWith(`mobile${sep}`)) {
    inputs.update(readFileSync(join(root, 'mobile', 'pnpm-lock.yaml')))
  }
  return inputs.digest()
}

function fileInfo(path, limit = maxBytes) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  return info?.isFile() && info.size > 0 && info.size <= limit ? info : null
}

// Each slot contains the input key, a SHA-256 checksum, then Bun's build info.
function matchingSeed(slot, key, destination) {
  const info = fileInfo(slot, maxBytes + 2 * digestBytes)
  if (!info || info.size <= 2 * digestBytes || Date.now() - info.mtimeMs >= maxAgeMs) {
    return false
  }
  const fd = openSync(slot, 'r')
  try {
    const header = Buffer.alloc(digestBytes)
    if (readSync(fd, header) !== header.length || !header.equals(key)) {
      return false
    }
    if (destination) {
      const bytes = readFileSync(fd)
      const data = bytes.subarray(digestBytes)
      if (!data.length || !hash('sha256', data, 'buffer').equals(bytes.subarray(0, digestBytes))) {
        return false
      }
      writeFileSync(destination, data, { flag: 'wx', mode: 0o600 })
    }
    return true
  } finally {
    closeSync(fd)
  }
}

function publishSeed(slot, key, data) {
  const staging = `${slot}.${randomUUID()}`
  const fd = openSync(staging, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, key)
      writeFileSync(fd, hash('sha256', data, 'buffer'))
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    renameSync(staging, slot)
  } finally {
    rmSync(staging, { force: true })
  }
}

function removeScratch(path) {
  try {
    rmSync(path, { force: true })
  } catch {
    // Leave locked files for normal worktree cache cleanup.
  }
}

function prepareSharedSeed(context, scratch) {
  const { root, file } = context
  const common = sharedRoot(root)
  if (
    !common ||
    realpathSync(dirname(file)) !== join(realpathSync(root), relative(root, dirname(file)))
  ) {
    return
  }
  const directory = join(common, 'orca-cache', 'bun-typecheck-v1')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (realpathSync(directory) !== directory) {
    return
  }
  const slot = join(directory, `${basename(file)}.seed`)
  const key = inputKey(context)
  const local = fileInfo(file)
  // A concurrent check in this worktree must never publish another check's output.
  if (local) {
    copyFileSync(file, scratch, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  } else {
    matchingSeed(slot, key, scratch)
  }
  const before = fileInfo(scratch)
  return (success) => {
    try {
      const after = fileInfo(scratch)
      if (!after) {
        return
      }
      const changed = before?.mtimeMs !== after.mtimeMs || before?.size !== after.size
      if (success) {
        try {
          if ((changed || !matchingSeed(slot, key)) && key.equals(inputKey(context))) {
            publishSeed(slot, key, readFileSync(scratch))
          }
        } catch {
          // Keep the private result even if the shared directory becomes unavailable.
        }
      }
      if (!local) {
        linkSync(scratch, file)
      } else if (changed && fileInfo(file)?.mtimeMs === local.mtimeMs) {
        renameSync(scratch, file)
      }
    } catch {
      // A cache race or an unavailable directory must never change the check's result.
    } finally {
      removeScratch(scratch)
    }
  }
}

export function prepareBunTypecheck(config, root, threads, cwd = root) {
  const version = readPinnedBunVersion(root)
  const directory = join(bunTypecheckCacheParent(root), version)
  const project = relative(root, resolve(root, config)).replaceAll(/[\\/]/g, '-')
  const stem = join(directory, `${project}-${threads}`)
  // Unchanged checks leave build info untouched. Refresh its age or recreate it after cleanup.
  try {
    const now = new Date()
    utimesSync(directory, now, now)
  } catch {
    mkdirSync(directory, { recursive: true })
  }
  const args = (path) => [
    '--incremental',
    '--tsBuildInfoFile',
    relative(cwd, `${path}.tsbuildinfo`)
  ]
  if (!process.env.CI && process.env.ORCA_TYPECHECK_SHARED_CACHE !== '0') {
    const run = join(directory, randomUUID())
    // Bun inserts .bun-check before the build info extension.
    const file = `${stem}.bun-check.tsbuildinfo`
    const scratch = `${run}.bun-check.tsbuildinfo`
    try {
      const finish = prepareSharedSeed({ root, config, cwd, version, file }, scratch)
      if (finish) {
        return { args: args(run), finish }
      }
    } catch {
      removeScratch(scratch)
    }
  }
  return { args: args(stem) }
}
