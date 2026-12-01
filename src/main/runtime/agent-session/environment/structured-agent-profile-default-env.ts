import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizedOmpProfile } from '../../../../shared/agent-launch/startup/omp-profile'
import { getOrcaProfileListState } from '../../../orca-profiles/profile-index-store'

/** OMP_PROFILE also names a directory (`~/.omp/profiles/<name>`); keep it filesystem-plain. */
function slugifyForCliProfileName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * A zero-config default for the case where an Orca profile and an OMP profile already share a name:
 * the active Orca profile's slug becomes OMP_PROFILE, so that Orca profile's agents use the OMP
 * profile of the same name (its own auth, sessions and settings) without repeating the setting in
 * Settings → Agents. The caller overlays the user's own `agentDefaultEnv` on top, which always wins.
 *
 * It only ever names a profile OMP already has. OMP_PROFILE selects an isolated store, so naming one
 * that does not exist silently starts an empty, signed-out profile: an Orca profile called "Personal"
 * must not turn the user's default OMP into a fresh `personal`. When no OMP profile matches (or the
 * slug is OMP's own `default`), nothing is injected and OMP resolves its profile as it always did,
 * e.g. through a launcher command configured for that Orca profile.
 */
export function structuredAgentProfileDefaultEnv(
  agent: string,
  options: { homeDir?: string; env?: NodeJS.ProcessEnv } = {}
): Record<string, string> {
  if (agent !== 'omp') {
    return {}
  }
  const { activeProfileId, profiles } = getOrcaProfileListState()
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId)
  if (!activeProfile) {
    return {}
  }
  const ompProfile = normalizedOmpProfile(slugifyForCliProfileName(activeProfile.name))
  if (!ompProfile) {
    return {}
  }
  // Same config root OMP and the session scanner use (see omp-session-root.ts).
  const env = options.env ?? process.env
  const configRoot = join(options.homeDir ?? homedir(), env.PI_CONFIG_DIR || '.omp')
  return existsSync(join(configRoot, 'profiles', ompProfile)) ? { OMP_PROFILE: ompProfile } : {}
}
