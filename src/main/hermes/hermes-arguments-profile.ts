// The profile a Hermes agent's Arguments select (`-p`/`--profile`), which its terminal runs, so
// Orca's chats and its plugin follow it too.
import { join } from 'node:path'
import {
  HERMES_PROFILE_NAME,
  parseHermesProfileFlag
} from '../../shared/agent-launch/startup/hermes-profile'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { hermesProfileIsLive } from '../../shared/hermes/hermes-active-profile-home'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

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
      `[hermes] ignored the profile in Hermes' Arguments: ${error instanceof Error ? error.message : String(error)}`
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
    `[hermes] Hermes profile '${profile}' in Hermes' Arguments does not exist. Create it with: hermes profile create ${profile}`
  )
  return null
}

/** The profile selected by `HERMES_PROFILE`, with an explicit launch entry overriding `processEnv`. */
export function hermesEnvProfile(
  launchEnv: Readonly<Record<string, string | undefined>>,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string | null {
  const fromLaunch = readEnvironmentVariable(launchEnv, 'HERMES_PROFILE', platform)
  const raw =
    fromLaunch !== undefined
      ? fromLaunch
      : readEnvironmentVariable(processEnv, 'HERMES_PROFILE', platform)
  if (raw === undefined) {
    return null
  }
  const profile = raw.trim().toLowerCase()
  if (!profile) {
    return null
  }
  if (profile === 'default' || HERMES_PROFILE_NAME.test(profile)) {
    return profile
  }
  warnHermesProfileOnce(`[hermes] ignored invalid HERMES_PROFILE '${raw}'`)
  return null
}

/** The named profile these settings' Hermes Arguments or `HERMES_PROFILE` env run, if any. */
export function hermesSettingsNamedProfile(
  settings: AgentLaunchProfileSettings,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string | null {
  const fromArgs = hermesArgumentsProfile(() => structuredAgentConfiguredArgs('hermes', settings))
  const profile =
    fromArgs ??
    hermesEnvProfile(resolveTuiAgentLaunchEnv('hermes', settings, platform), processEnv, platform)
  return profile === 'default' ? null : profile
}

/** The HERMES_HOME these settings' own launch env pins, which a chat's account binding reads first. */
function hermesLaunchEnvHome(
  settings: AgentLaunchProfileSettings,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  return readEnvironmentVariable(
    resolveTuiAgentLaunchEnv('hermes', settings, platform),
    'HERMES_HOME',
    platform
  )
}

/** The home Hermes launches with these settings run from: the absolute HERMES_HOME their env pins,
 *  else `processHome`. */
export function hermesSettingsHome(
  settings: AgentLaunchProfileSettings,
  processHome: string
): string {
  return resolveAbsoluteDirOverride(hermesLaunchEnvHome(settings), processHome)
}

/** Whether a settings save moved Hermes' launches to a home or named profile that must now get
 *  Orca's plugin, or its chats there lose it. */
export function hermesLaunchNeedsPlugin(
  before: AgentLaunchProfileSettings,
  after: AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
): boolean {
  const argsChanged = before.agentDefaultArgs?.hermes !== after.agentDefaultArgs?.hermes
  const envChanged = before.agentDefaultEnv?.hermes !== after.agentDefaultEnv?.hermes
  if ((!argsChanged && !envChanged) || !isAgentStatusHooksEnabledForAgent(after, 'hermes')) {
    return false
  }
  if (envChanged && hermesLaunchEnvHome(before) !== hermesLaunchEnvHome(after)) {
    return true
  }
  const profile = hermesSettingsNamedProfile(after)
  return profile !== null && profile !== hermesSettingsNamedProfile(before)
}

/** The named profile home under `root` these settings' Hermes Arguments run, if any. */
export async function hermesSettingsProfileHome(
  root: string,
  settings: AgentLaunchProfileSettings
): Promise<string | null> {
  const profile = hermesSettingsNamedProfile(settings)
  return profile ? liveHermesProfileHome(root, profile) : null
}
