import {
  agentPermissionHostPlatform,
  permissionEnvNameMatches
} from '../permissions/agent-permission-env'
import type {
  AgentLaunchSettingsMutation,
  AgentLaunchSettingsSource
} from './agent-launch-settings'
import { resolveTuiAgentLaunchEnv } from './tui-agent-launch-defaults'
import {
  agentPermissionEnv,
  applyAgentPermissionOverrides,
  hasTypedAgentPermission,
  resolveAgentPermission,
  type AgentPermissionChoice
} from '../permissions/tui-agent-permission-choice'
import { liftAgentPermissionEnv } from '../permissions/tui-agent-permission-lift'
import type { TuiAgent } from '../catalog/tui-agent'

/** An agent's choice changed only when it differs from what it resolves to now. */
export function choiceUpdate(
  settings: AgentLaunchSettingsSource,
  agent: TuiAgent,
  choice: AgentPermissionChoice
): AgentLaunchSettingsSource {
  return resolveAgentPermission(agent, settings).choice === choice
    ? {}
    : applyAgentPermissionOverrides(settings, [agent], choice)
}

function hasEnvPermission(agent: TuiAgent): boolean {
  return Object.keys(agentPermissionEnv(agent, 'full-access')).length > 0
}

/** A whole env record as its terminal gets it; for Goose, the bypass entry is the choice. */
export function legacyEnvUpdates(
  settings: AgentLaunchSettingsSource,
  agent: TuiAgent,
  env: Record<string, string>,
  platform: NodeJS.Platform | undefined = agentPermissionHostPlatform()
): AgentLaunchSettingsSource {
  if (!hasEnvPermission(agent)) {
    return { agentDefaultEnv: { ...settings.agentDefaultEnv, [agent]: env } }
  }
  const previous = resolveTuiAgentLaunchEnv(agent, settings, platform)
  const names = Object.keys(agentPermissionEnv(agent, 'full-access'))
  const carrier = (value: Record<string, string>) =>
    Object.entries(value)
      .filter(([key]) => names.some((name) => permissionEnvNameMatches(key, name, platform)))
      .sort(([a], [b]) => a.localeCompare(b))
  if (JSON.stringify(carrier(previous)) === JSON.stringify(carrier(env))) {
    const user = { ...env }
    for (const [key] of carrier(env)) {
      delete user[key]
    }
    return {
      agentDefaultEnv: {
        ...settings.agentDefaultEnv,
        [agent]: {
          ...user,
          ...Object.fromEntries(carrier(settings.agentDefaultEnv?.[agent] ?? {}))
        }
      }
    }
  }
  const lifted = liftAgentPermissionEnv(agent, env, platform)
  return {
    agentDefaultEnv: { ...settings.agentDefaultEnv, [agent]: lifted.env },
    ...choiceUpdate(settings, agent, lifted.choice ?? 'own')
  }
}

export function agentEnvironmentMutationUpdates(
  settings: AgentLaunchSettingsSource,
  mutation: Extract<
    AgentLaunchSettingsMutation,
    { type: 'environment-set' | 'environment-remove' }
  >,
  platform: NodeJS.Platform
): AgentLaunchSettingsSource {
  // Edits the env the terminal gets, so removing Goose's published bypass entry means own.
  const env = { ...resolveTuiAgentLaunchEnv(mutation.agent, settings, platform) }
  // Windows environment names are case insensitive on the execution host.
  for (const name of Object.keys(env)) {
    if (
      name === mutation.name ||
      (platform === 'win32' && name.toLowerCase() === mutation.name.toLowerCase())
    ) {
      delete env[name]
    }
  }
  const nextEnv =
    mutation.type === 'environment-set' ? { ...env, [mutation.name]: mutation.value } : env
  if (hasTypedAgentPermission(settings)) {
    return legacyEnvUpdates(settings, mutation.agent, nextEnv, platform)
  }
  return { agentDefaultEnv: { ...settings.agentDefaultEnv, [mutation.agent]: nextEnv } }
}

type EnvironmentPatch = Extract<AgentLaunchSettingsMutation, { type: 'environment-patch' }>

function carrierEnv(agent: TuiAgent, env: Record<string, string>, platform: NodeJS.Platform) {
  const names = Object.keys(agentPermissionEnv(agent, 'full-access'))
  return Object.fromEntries(
    Object.entries(env).filter(([key]) =>
      names.some((name) => permissionEnvNameMatches(key, name, platform))
    )
  )
}

export function agentEnvironmentPatch(
  agent: TuiAgent,
  origin: Record<string, string>,
  next: Record<string, string>,
  platform: NodeJS.Platform
): EnvironmentPatch {
  return {
    type: 'environment-patch',
    agent,
    set: Object.fromEntries(Object.entries(next).filter(([key, value]) => origin[key] !== value)),
    remove: Object.keys(origin).filter((key) => !Object.hasOwn(next, key)),
    expectedCarrierEnv: carrierEnv(agent, origin, platform)
  }
}

export function agentEnvironmentPatchUpdates(
  settings: AgentLaunchSettingsSource,
  patch: EnvironmentPatch,
  platform: NodeJS.Platform
): AgentLaunchSettingsSource {
  const { agent, set, remove, expectedCarrierEnv } = patch
  const env = { ...resolveTuiAgentLaunchEnv(agent, settings, platform) }
  const setNames = Object.keys(set)
  const touched = new Set([...remove, ...setNames])
  const carrier = carrierEnv(agent, env, platform)
  if (
    Object.keys(agentPermissionEnv(agent, 'full-access')).some((name) =>
      [...touched].some((key) => permissionEnvNameMatches(key, name, platform))
    ) &&
    (Object.keys(carrier).length !== Object.keys(expectedCarrierEnv).length ||
      Object.entries(carrier).some(([key, value]) => expectedCarrierEnv[key] !== value))
  ) {
    throw new Error('Agent permissions changed while editing the environment.')
  }
  const existing = remove.filter((key) => Object.hasOwn(env, key))
  if (!existing.length && !setNames.length) {
    return {}
  }
  for (const key of existing) {
    delete env[key]
  }
  if (platform === 'win32') {
    const replaced = new Set(setNames.map((key) => key.toUpperCase()))
    for (const key of Object.keys(env)) {
      if (replaced.has(key.toUpperCase())) {
        delete env[key]
      }
    }
  }
  const next = { ...env, ...set }
  return hasTypedAgentPermission(settings)
    ? legacyEnvUpdates(settings, agent, next, platform)
    : { agentDefaultEnv: { ...settings.agentDefaultEnv, [agent]: next } }
}
