// The profile a Hermes agent's Arguments select (`-p`/`--profile`), which its terminal runs, so
// Orca's chats and its plugin follow it too.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HERMES_PROFILE_NAME, hermesProfileRoot } from '#shared/agent-launch/startup/hermes-profile'
import { parseHermesProfileFlag } from '#shared/agent-launch/startup/hermes-profile-flag'
import { hermesProfileIsLive } from '#shared/hermes/hermes-active-profile-home'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import { errorMessage } from '#shared/errors/error-message'

// Resolves repeat on every chat start and catalog read; one line per problem is enough.
const warned = new Set<string>()
export function warnHermesProfileOnce(message: string): void {
  if (!warned.has(message)) {
    warned.add(message)
    console.warn(message)
  }
}

/** The profile the Arguments select. Arguments that don't parse, or name a profile Hermes would
 *  refuse, select none (with a warning), so a chat still runs where bare `hermes` does. */
export function hermesArgumentsProfile(readArgs: () => readonly string[]): string | null {
  try {
    return parseHermesProfileFlag(readArgs())
  } catch (error) {
    warnHermesProfileOnce(
      `[hermes] ignored the profile in Hermes' Arguments: ${errorMessage(error)}`
    )
    return null
  }
}

/** `<root>/profiles/<profile>` when `hermes -p <profile>` would run it, which needs a live profile. */
export async function liveHermesProfileHome(root: string, profile: string): Promise<string | null> {
  const home = join(root, 'profiles', profile)
  if (await hermesProfileIsLive(home)) {
    return home
  }
  warnHermesProfileOnce(
    `[hermes] Hermes profile '${profile}' does not exist. Create it with: hermes profile create ${profile}`
  )
  return null
}

/** The HERMES_HOME these settings' own launch env pins, which a chat's account binding reads first. */
function hermesLaunchEnvHome(settings: AgentLaunchProfileSettings): string | undefined {
  return resolveTuiAgentLaunchEnv('hermes', settings).HERMES_HOME
}

/** The home Hermes launches with these settings run from: the absolute HERMES_HOME their env pins,
 *  else `processHome`. */
export function hermesSettingsHome(
  settings: AgentLaunchProfileSettings,
  processHome: string
): string {
  return resolveAbsoluteDirOverride(hermesLaunchEnvHome(settings), processHome)
}

/** A terminal's explicit -p wins over the pinned home and its sticky profile. */
export function hermesTerminalHome(
  home: string,
  settings: AgentLaunchProfileSettings,
  profile = parseHermesProfileFlag(structuredAgentConfiguredArgs('hermes', settings))
): Promise<string | null> {
  return hermesPluginHome(home, profile)
}

/** A stale active_profile stops Hermes startup. Never provision the root as a fallback. */
export async function hermesPluginHome(
  home: string,
  profile: string | null = null
): Promise<string | null> {
  const root = hermesProfileRoot(home)
  if (profile === null) {
    if (home !== root) {
      return home
    }
    try {
      profile = (await readFile(join(home, 'active_profile'), 'utf8')).trim().toLowerCase()
    } catch (error) {
      return isFileMissing(error) ? home : null
    }
    if (!profile) {
      return home
    }
  }
  if (!HERMES_PROFILE_NAME.test(profile)) {
    return null
  }
  return profile === 'default' ? root : liveHermesProfileHome(root, profile)
}
