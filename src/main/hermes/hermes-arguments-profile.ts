// The profile a Hermes agent's Arguments select (`-p`/`--profile`), which its terminal runs, so
// Orca's chats and its plugin follow it too.
import { join } from 'node:path'
import { parseHermesProfileFlag } from '#shared/agent-launch/startup/hermes-profile'
import { hermesProfileIsLive } from '#shared/hermes/hermes-active-profile-home'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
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
    `[hermes] Hermes profile '${profile}' in Hermes' Arguments does not exist. Create it with: hermes profile create ${profile}`
  )
  return null
}

/** The named profile these settings' Hermes Arguments run, if any. */
export function hermesSettingsNamedProfile(settings: AgentLaunchProfileSettings): string | null {
  const profile = hermesArgumentsProfile(() => structuredAgentConfiguredArgs('hermes', settings))
  return profile === 'default' ? null : profile
}

/** The HERMES_HOME these settings' own launch env pins, which a chat's account binding reads first. */
function hermesLaunchEnvHome(settings: AgentLaunchProfileSettings): string | undefined {
  return expandHomeEnv(resolveTuiAgentLaunchEnv('hermes', settings)).HERMES_HOME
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
  return argsChanged && profile !== null && profile !== hermesSettingsNamedProfile(before)
}

/** The named profile home under `root` these settings' Hermes Arguments run, if any. */
export async function hermesSettingsProfileHome(
  root: string,
  settings: AgentLaunchProfileSettings
): Promise<string | null> {
  const profile = hermesSettingsNamedProfile(settings)
  return profile ? liveHermesProfileHome(root, profile) : null
}

type HermesTarget = { home: string; profile: string | null }
const heldRepairs = new WeakMap<Promise<void>, WeakMap<object, HermesTarget>>()

export function claimHeldHermesRepair(
  proof: Promise<void>,
  owner: object,
  settings: AgentLaunchProfileSettings
): boolean {
  const repairs = heldRepairs.get(proof) ?? new WeakMap<object, HermesTarget>()
  heldRepairs.set(proof, repairs)
  const previous = repairs.get(owner)
  const home = hermesSettingsHome(settings, '')
  const profile = hermesSettingsNamedProfile(settings)
  if (previous?.home === home && previous.profile === profile) {
    return false
  }
  repairs.set(owner, { home, profile })
  return true
}

/** Forget a held claim whose install failed, so the same target can be repaired again. */
export function releaseHeldHermesRepair(
  proof: Promise<void>,
  owner: object,
  statuses: readonly { agent: string; state: string }[]
): void {
  // Only a failed write is retried; a skip (no CLI, unknown presence) would just repeat discovery.
  const hermes = statuses.find((status) => status.agent === 'hermes')
  if (hermes && (hermes.state === 'error' || hermes.state === 'partial')) {
    heldRepairs.get(proof)?.delete(owner)
  }
}
