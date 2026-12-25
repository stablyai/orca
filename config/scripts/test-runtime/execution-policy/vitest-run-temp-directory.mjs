import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Tests bind Unix sockets below the temp root; on macOS (104-byte sun_path) some fail about four chars
// past its 50-char default root, so a run root never grows past that and macOS's default falls back to /tmp.
const MAX_POSIX_ROOT_LENGTH = 50
const RUN_PREFIX = 'ov-'

// macOS /tmp is a symlink to /private/tmp; a root that is not its own real path breaks tests that resolve paths.
function shortPosixRoot() {
  try {
    return realpathSync('/tmp')
  } catch {
    return '/tmp'
  }
}

function resolveRunTempBase(base) {
  return process.platform !== 'win32' &&
    join(base, `${RUN_PREFIX}XXXXXX`).length > MAX_POSIX_ROOT_LENGTH
    ? shortPosixRoot()
    : base
}

function directoryIdentity(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  return stat && `${stat.dev}:${stat.ino}`
}

/**
 * A new temp root for this run alone, so files tests leave in os.tmpdir() go when the run ends.
 * Other runs share the parent and no name or pid proves theirs are abandoned, so only this one is ever removed.
 */
export function createRunTempDirectory({ base = tmpdir() } = {}) {
  const path = mkdtempSync(join(resolveRunTempBase(base), RUN_PREFIX))
  const created = directoryIdentity(path)
  return {
    path,
    // os.tmpdir() reads TMPDIR on POSIX and TEMP, then TMP, on Windows.
    env: { TMPDIR: path, TEMP: path, TMP: path },
    /** Returns why the directory could not be removed, or null once it is gone. */
    remove: () => {
      try {
        if (directoryIdentity(path) !== created) {
          return `Skipped temp cleanup: ${path} is no longer the directory this run created.`
        }
        rmSync(path, { recursive: true, force: true, maxRetries: 3 })
        return null
      } catch (error) {
        return `Could not finish removing ${path}: ${error.message}`
      }
    }
  }
}
