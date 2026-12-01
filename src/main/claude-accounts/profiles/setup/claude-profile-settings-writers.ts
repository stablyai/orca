import { dirname, join, relative, sep } from 'node:path'
import { lock } from 'proper-lockfile'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { ClaudeProfileSurfaceOutcome } from '../claude-profile-report'

// A live holder refreshes the lock; one this old was left by a thread that died.
const STALE_MS = 10_000
const LOCK_RETRIES = { retries: 40, factor: 1.2, minTimeout: 25, maxTimeout: 250 }

/** True for `<dataRoot>/claude-profiles/<id>/home`, an account folder Orca manages. */
export function isClaudeProfileHome(dataRoot: string, dir: string): boolean {
  const parts = relative(join(dataRoot, 'claude-profiles'), dir).split(sep)
  return parts.length === 2 && parts[1] === 'home' && parts[0] !== '' && parts[0] !== '..'
}

/**
 * One writer at a time for an account folder's settings.json: the setup worker and theme sync on
 * main each read, merge and save the whole file, so overlapping runs would drop each other's keys.
 * A directory lock, so it holds across threads as well as processes.
 */
export async function withClaudeProfileSettingsLock<T>(
  profileHome: string,
  run: () => Promise<T>
): Promise<T> {
  const release = await lock(profileHome, {
    // Beside the setup marker, outside the folder Claude reads and Orca shares.
    lockfilePath: join(dirname(profileHome), 'settings.lock'),
    realpath: false,
    stale: STALE_MS,
    retries: LOCK_RETRIES,
    onCompromised: () => {}
  })
  try {
    return await run()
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
