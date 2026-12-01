import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { lock } from 'proper-lockfile'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  ClaudeProfileSurfaceError,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'

// A live holder refreshes the lock; one this old was left by a thread that died.
const STALE_MS = 10_000
// About 13s of retries, so a lock a killed worker left behind goes stale before the wait ends.
const LOCK_RETRIES = { retries: 60, factor: 1.2, minTimeout: 25, maxTimeout: 250 }
// A holder whose last refresh is this old may already have been replaced.
const HELD_MARGIN_MS = 2_000

/** True for `<dataRoot>/claude-profiles/<id>/home`, an account folder Orca manages. */
export function isClaudeProfileHome(dataRoot: string, dir: string): boolean {
  const path = relative(join(dataRoot, 'claude-profiles'), dir)
  const parts = path.split(sep)
  return (
    !isAbsolute(path) &&
    parts.length === 2 &&
    parts[1] === 'home' &&
    parts[0] !== '' &&
    parts[0] !== '..'
  )
}

/**
 * One writer at a time for an account folder's settings.json: the setup worker and theme sync on
 * main each read, merge and save the whole file, so overlapping runs would drop each other's keys.
 * A directory lock, so it holds across threads as well as processes.
 */
export async function withClaudeProfileSettingsLock<T>(
  profileHome: string,
  /** Await `assertHeld` right before each synchronous read and save of settings.json. */
  run: (assertHeld: () => Promise<void>) => Promise<T>
): Promise<T> {
  // Beside the setup marker, outside the folder Claude reads and Orca shares.
  const lockPath = join(dirname(profileHome), 'settings.lock')
  let compromised = false
  const release = await lock(profileHome, {
    lockfilePath: lockPath,
    realpath: false,
    stale: STALE_MS,
    retries: LOCK_RETRIES,
    onCompromised: () => {
      compromised = true
    }
  })
  const { ino } = await stat(lockPath)
  // A stalled holder must not save over the writer that took its expired lock.
  const assertHeld = async (): Promise<void> => {
    const info = await stat(lockPath).catch(() => null)
    if (compromised || info?.ino !== ino || Date.now() - info.mtimeMs > STALE_MS - HELD_MARGIN_MS) {
      throw new ClaudeProfileSurfaceError('locked', 'Lost the account settings lock')
    }
  }
  try {
    return await run(assertHeld)
  } finally {
    await release().catch(() => {})
  }
}

export type ClaudeProfileHookInstaller = (target: { configDir: string }) => AgentHookInstallStatus

/** Where an account folder's settings.json syncs from, and the record of its last sync. */
export function claudeProfileSettingsPaths(
  profileHome: string,
  defaultHome: string
): [source: string, target: string, record: string] {
  return [
    join(defaultHome, 'settings.json'),
    join(profileHome, 'settings.json'),
    // Beside the setup marker, outside the folder Claude reads.
    join(dirname(profileHome), 'settings-sync.json')
  ]
}

/** Run after the settings copy, so hook entries it replaced are put back. Null skips hooks. */
export function installClaudeProfileHooks(
  profileHome: string,
  installHooks: ClaudeProfileHookInstaller | null
): ClaudeProfileSurfaceOutcome {
  if (!installHooks) {
    return 'absent'
  }
  const status = installHooks({ configDir: profileHome })
  if (status.state !== 'installed') {
    throw new Error(status.detail ?? `Claude hooks ${status.state}`)
  }
  return 'merged'
}
