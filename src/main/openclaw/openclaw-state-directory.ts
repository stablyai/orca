import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i

/** The folder OpenClaw itself would use: Orca pins the result, and a pinned folder outranks the
 *  user's profile. Reads `~` as OpenClaw does, from its own home. */
export function openClawStateDirectory(homePath: string, env: NodeJS.ProcessEnv): string {
  const from = (home: string, path: string | undefined): string | undefined =>
    path?.trim().replace(/^~(?=$|[\\/])/, () => home)
  const home = resolveAbsoluteDirOverride(from(homePath, env.OPENCLAW_HOME), homePath)
  const profile = env.OPENCLAW_PROFILE?.trim() ?? ''
  const named = PROFILE_NAME.test(profile) && profile.toLowerCase() !== 'default'
  return resolveAbsoluteDirOverride(
    from(home, env.OPENCLAW_STATE_DIR),
    join(home, named ? `.openclaw-${profile}` : '.openclaw')
  )
}
