import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { ClaudeProfileSurfaceOutcome } from '../claude-profile-report'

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
