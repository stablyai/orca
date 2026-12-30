import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const KEPT_BUILDS = 5

function cacheDirectory(env = process.env) {
  const userCache =
    process.platform === 'win32'
      ? (env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'))
      : (env.XDG_CACHE_HOME ?? join(homedir(), '.cache'))
  return join(userCache, 'orca-xterm-build')
}

/** A finished build of the same inputs, from any worktree on this machine. */
export function restoreSharedOutput(key, outputRoot) {
  const entry = join(cacheDirectory(), key)
  if (!existsSync(entry)) {
    return false
  }
  try {
    cpSync(entry, outputRoot, { recursive: true })
    const now = new Date()
    utimesSync(entry, now, now)
    return true
  } catch {
    // Another worktree can prune the entry mid-copy.
    rmSync(outputRoot, { recursive: true, force: true })
    return false
  }
}

/** Renamed into place, so other worktrees only ever see whole builds. */
export function saveSharedOutput(key, outputRoot) {
  const directory = cacheDirectory()
  const staging = join(directory, `${key}.${randomUUID().slice(0, 8)}`)
  try {
    mkdirSync(directory, { recursive: true })
    cpSync(outputRoot, staging, { recursive: true })
    renameSync(staging, join(directory, key))
    const byAge = readdirSync(directory)
      .map((name) => ({ name, used: statSync(join(directory, name)).mtimeMs }))
      .sort((a, b) => b.used - a.used)
    for (const { name } of byAge.slice(KEPT_BUILDS)) {
      // Out of the way first: an interrupted delete must not leave half a build under its key.
      const discarded = join(directory, `${name.split('.')[0]}.${randomUUID().slice(0, 8)}`)
      renameSync(join(directory, name), discarded)
      rmSync(discarded, { recursive: true, force: true })
    }
  } catch {
    // The cache only saves time; a read-only home must not fail the build.
    rmSync(staging, { recursive: true, force: true })
  }
}
