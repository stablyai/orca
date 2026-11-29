import { getOrcaProfileListState } from '../../../orca-profiles/profile-index-store'

/** OMP_PROFILE accepts any string, but it also names a directory (`~/.omp/profiles/<name>`); keep it filesystem-plain. */
function slugifyForCliProfileName(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'default'
  )
}

/**
 * A zero-config default: when the active Orca profile's own agent CLI has a
 * matching named-profile concept (OMP's `OMP_PROFILE`/`--profile`), feed it
 * the Orca profile's name, so each Orca profile keeps that CLI's own auth,
 * sessions and settings separate too — without the user manually repeating
 * the setting in every Orca profile's Settings → Agents env overrides. The
 * caller overlays the user's own `agentDefaultEnv` override on top, which
 * always wins if they set OMP_PROFILE explicitly.
 */
export function structuredAgentProfileDefaultEnv(agent: string): Record<string, string> {
  if (agent !== 'omp') {
    return {}
  }
  const { activeProfileId, profiles } = getOrcaProfileListState()
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId)
  if (!activeProfile) {
    return {}
  }
  return { OMP_PROFILE: slugifyForCliProfileName(activeProfile.name) }
}
