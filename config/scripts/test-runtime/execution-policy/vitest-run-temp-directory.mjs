import { randomBytes } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

// Tests bind Unix sockets below the temp root; on macOS (104-byte sun_path) some fail about four chars
// past its 50-char default root, so a run root never grows past that and macOS's default falls back to /tmp.
const MAX_POSIX_ROOT_LENGTH = 50
const RUN_DIRECTORY = /^ov([0-9a-z]+)(?:-[0-9a-f]+)?$/
// Only directories carrying it are ours to sweep; a bare `ov…` name could belong to anyone.
const MARKER = '.orca-vitest-run'
const FOREIGN_MAX_AGE_MS = 24 * 60 * 60 * 1000

// A sandbox sharing /tmp has its own PIDs, so a launcher alive outside it looks dead inside.
function readPidNamespace() {
  try {
    return readlinkSync('/proc/self/ns/pid')
  } catch {
    return process.platform === 'linux' ? 'unknown' : process.platform
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function remove(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 3 })
}

/** Run directories whose launcher died before it could remove them. */
export function sweepStaleRunDirectories(
  base,
  { ownPid = process.pid, alive = isAlive, pidNamespace = readPidNamespace() } = {}
) {
  let names
  try {
    names = readdirSync(base)
  } catch {
    return
  }
  for (const name of names) {
    const pid = Number.parseInt(RUN_DIRECTORY.exec(name)?.[1] ?? '', 36)
    const path = join(base, name)
    if (!(pid > 0)) {
      continue
    }
    try {
      const marker = join(path, MARKER)
      const sameNamespace = readFileSync(marker, 'utf8') === pidNamespace
      const stale = sameNamespace
        ? pid !== ownPid && !alive(pid)
        : Date.now() - statSync(marker).mtimeMs > FOREIGN_MAX_AGE_MS
      if (stale) {
        remove(path)
      }
    } catch {
      // No marker, or another launcher is sweeping it too.
    }
  }
}

// macOS /tmp is a symlink to /private/tmp; a root that is not its own real path breaks tests that resolve paths.
function shortPosixRoot() {
  try {
    return realpathSync('/tmp')
  } catch {
    return '/tmp'
  }
}

export function resolveRunTempBase(base, name, platform = process.platform) {
  return platform !== 'win32' && join(base, name).length > MAX_POSIX_ROOT_LENGTH
    ? shortPosixRoot()
    : base
}

// Each parent must protect its child's name, including sticky directories like /tmp.
function canShareBundles(path) {
  // macOS and Windows ACLs can grant rights beyond the mode bits.
  if (process.platform !== 'linux' || !isAbsolute(path)) {
    return false
  }
  try {
    const user = process.geteuid()
    let current = '/'
    for (const part of path.split('/')) {
      current = join(current, part)
      const entry = lstatSync(current)
      if (!entry.isDirectory() || (entry.uid !== user && entry.uid !== 0)) {
        return false
      }
      if ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

/** A per-run temp root, so files tests leave in os.tmpdir() go when the run ends; null keeps the inherited one. */
export function createRunTempDirectory({ base: requested = tmpdir(), pid = process.pid } = {}) {
  // Sandboxed launchers often share a PID, so the PID alone is not unique.
  const name = `ov${pid.toString(36)}-${randomBytes(3).toString('hex')}`
  const base = resolveRunTempBase(requested, name)
  sweepStaleRunDirectories(base, { ownPid: pid })
  const path = join(base, name)
  try {
    mkdirSync(path, { mode: 0o700 })
    writeFileSync(join(path, MARKER), readPidNamespace())
  } catch {
    return null
  }
  return {
    path,
    canShareBundles: canShareBundles(path),
    // os.tmpdir() reads TMPDIR on POSIX and TEMP, then TMP, on Windows.
    env: { TMPDIR: path, TEMP: path, TMP: path },
    remove: () => {
      try {
        remove(path)
      } catch {
        // A straggling child still holds a file (Windows); the next run's sweep removes it.
      }
    }
  }
}
