import { runProcessSync } from '@orca/process-host'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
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

function fileInfo(path, limit = maxBytes) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  return info?.isFile() && info.size > 0 && info.size <= limit ? info : null
}

function atomicWrite(path, data, digest) {
  const staging = `${path}.${randomUUID()}`
  const fd = openSync(staging, 'wx', 0o600)
  try {
    try {
      if (digest) {
        writeFileSync(fd, digest)
      }
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    if (digest) {
      renameSync(staging, path)
    } else {
      // A simultaneous local check may already have created its own build info.
      linkSync(staging, path)
    }
  } finally {
    rmSync(staging, { force: true })
  }
}

function prepareSharedSeed({ root, config, cwd, version, file }) {
  if (process.env.CI || process.env.ORCA_TYPECHECK_SHARED_CACHE === '0') {
    return
  }
  try {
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
    const project = relative(root, resolve(root, config))
    const inputs = createHash('sha256')
      .update(
        JSON.stringify([
          process.platform,
          process.arch,
          version,
          basename(file),
          project,
          relative(root, cwd)
        ])
      )
      .update(readFileSync(resolve(root, config)))
      .update(readFileSync(join(root, 'pnpm-lock.yaml')))
    if (project.startsWith(`mobile${sep}`)) {
      inputs.update(readFileSync(join(root, 'mobile', 'pnpm-lock.yaml')))
    }

    // One bounded slot per project/thread count. The prefix covers both compatibility and contents.
    const checksum = (data) => inputs.copy().update(data).digest()
    const seed = fileInfo(slot, maxBytes + digestBytes)
    const recent = seed && Date.now() - seed.mtimeMs < maxAgeMs
    let before = fileInfo(file)
    if (!before && recent) {
      const bytes = readFileSync(slot)
      const data = bytes.subarray(digestBytes)
      if (data.length && checksum(data).equals(bytes.subarray(0, digestBytes))) {
        atomicWrite(file, data)
        before = fileInfo(file)
      }
    }

    return () => {
      try {
        const after = fileInfo(file)
        if (!after || (recent && before?.mtimeMs === after.mtimeMs)) {
          return
        }
        const data = readFileSync(file)
        if (after.size === data.length && fileInfo(file)?.mtimeMs === after.mtimeMs) {
          atomicWrite(slot, data, checksum(data))
        }
      } catch {
        // Publishing is optional even when the shared directory becomes unavailable.
      }
    }
  } catch {
    // A missing or unavailable seed just costs a cold check.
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
  // Bun inserts .bun-check before the build info extension.
  const file = `${stem}.bun-check.tsbuildinfo`
  return {
    args: ['--incremental', '--tsBuildInfoFile', relative(cwd, `${stem}.tsbuildinfo`)],
    publish: prepareSharedSeed({ root, config, cwd, version, file })
  }
}
