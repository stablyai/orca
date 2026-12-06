// The profile a Hermes agent's Arguments select (`-p`/`--profile`), which its terminal runs, so
// Orca's chats and its plugin follow it too.
import { join } from 'node:path'
import { parseHermesProfileFlag } from '../../shared/agent-launch/startup/hermes-profile'
import { hermesProfileIsLive } from '../../shared/hermes/hermes-active-profile-home'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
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

/** Whether `hermes <args>` runs the default profile, which is the root rather than a folder. */
export function hermesRunsDefaultProfile(args: readonly string[]): boolean {
  try {
    return parseHermesProfileFlag(args) === 'default'
  } catch {
    return false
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

/** The named profile these settings' Hermes Arguments run, if any. */
function hermesSettingsNamedProfile(settings: AgentLaunchProfileSettings): string | null {
  const profile = hermesArgumentsProfile(() => structuredAgentConfiguredArgs('hermes', settings))
  return profile === 'default' ? null : profile
}

/** Whether a settings save moved Hermes' Arguments to a named profile that must now get Orca's
 *  plugin, or its chats there lose it. */
export function hermesArgumentsProfileNeedsPlugin(
  before: AgentLaunchProfileSettings,
  after: AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
): boolean {
  if (
    before.agentDefaultArgs?.hermes === after.agentDefaultArgs?.hermes ||
    !isAgentStatusHooksEnabledForAgent(after, 'hermes')
  ) {
    return false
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
