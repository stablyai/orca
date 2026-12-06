import { endpointProfileSupportsAgent } from '../../shared/endpoint-profiles/endpoint-profile-types'
import type {
  EndpointProfile,
  EndpointProfileActiveIds
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import {
  bindEndpointProfileSession,
  type EndpointProfileSessionBinding
} from './endpoint-profile-session-binding'
import {
  prepareQwenEndpointProfileHome,
  qwenEndpointProfileHomeGeneration
} from './endpoint-profile-qwen-home'
import { readEndpointProfiles } from './endpoint-profile-store'
import { isUnattendedLaunch } from './unattended-launch-scope'

export type EndpointProfileLaunchSettings = { activeEndpointProfileIds?: EndpointProfileActiveIds }

export type EndpointProfileLaunchEnv = {
  env: Record<string, string>
  /** Why the agent starts on its own configuration; safe to show, never names the key. */
  notice?: string
}

const NONE: EndpointProfileLaunchEnv = { env: {} }

async function qwenCodeEnv(
  profile: EndpointProfile,
  launchEnv: Record<string, string | undefined> | undefined,
  generation: number
): Promise<EndpointProfileLaunchEnv> {
  if (profile.protocol !== 'openai') {
    return {
      env: {},
      notice: `"${profile.label}" is not OpenAI-compatible, so Qwen Code cannot use it.`
    }
  }
  try {
    const home = await prepareQwenEndpointProfileHome(profile, launchEnv ?? process.env, generation)
    // Qwen Code 0.29.x reads only QWEN_HOME; 1.0 reads QWEN_CONFIG_DIR first and ignores it then.
    return typeof home === 'string'
      ? { env: { QWEN_CONFIG_DIR: home, QWEN_HOME: home } }
      : { env: {}, notice: home.notice }
  } catch {
    return {
      env: {},
      notice: 'Orca could not prepare the Qwen Code folder for the selected endpoint profile.'
    }
  }
}

/** The env for a new `agent` session on this host: Qwen Code gets QWEN_CONFIG_DIR pointing at a managed folder written from the sealed key in main only. Never throws: a profile that is gone or cannot be opened leaves the agent on its own configuration. */
export async function endpointProfileLaunchEnv(
  agent: string,
  settings: EndpointProfileLaunchSettings | undefined,
  options: {
    unattended?: boolean
    /** Overrides the selection: the profile a chat is bound to. */
    profileId?: string
    /** The launch's own environment, whose Qwen folder the profile's folder is copied from. */
    env?: Record<string, string | undefined>
  } = {}
): Promise<EndpointProfileLaunchEnv> {
  const id =
    options.profileId ??
    (agent === 'qwen-code' ? settings?.activeEndpointProfileIds?.[agent] : undefined)
  if (!id || agent !== 'qwen-code') {
    return NONE
  }
  const generation = qwenEndpointProfileHomeGeneration(id)
  let profile: EndpointProfile | undefined
  try {
    profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
  } catch {
    return {
      env: {},
      notice: 'The selected endpoint profile could not be opened on this computer.'
    }
  }
  if (!profile || !endpointProfileSupportsAgent(profile, 'qwen-code')) {
    return { env: {}, notice: 'The selected endpoint profile is no longer available.' }
  }
  if ((options.unattended ?? isUnattendedLaunch()) && profile.allowAutomations !== true) {
    return NONE
  }
  return qwenCodeEnv(profile, options.env, generation)
}

/** `resolveLaunchEnv` with the profile's env on top, for a launch whose async step can read it (a model listing). */
export async function withEndpointProfileLaunchEnv(
  agent: string,
  settings: EndpointProfileLaunchSettings | undefined,
  resolveLaunchEnv: ((agent: string) => Record<string, string>) | undefined
): Promise<(agent: string) => Record<string, string>> {
  const { env } = await endpointProfileLaunchEnv(agent, settings)
  return (name) => ({ ...resolveLaunchEnv?.(name), ...env })
}

/** The profile env for a chat launch, logging why it was skipped. The chat's first launch fixes its profile and whether it was unattended (`bot` or an automation scope); every later launch reads that binding, so a new selection never moves an existing chat. */
export async function chatEndpointProfileEnv(
  agent: string,
  settings: EndpointProfileLaunchSettings | undefined,
  options: {
    bot: boolean
    sessionId?: string
    /** The chat already has a provider session, so it began before any profile applied to it. */
    hasSession?: boolean
    env?: Record<string, string | undefined>
    logger?: { warn: (message: string, fields: { scope: string; agent: string }) => void }
  }
): Promise<Record<string, string>> {
  const selected = agent === 'qwen-code' ? settings?.activeEndpointProfileIds?.[agent] : undefined
  const unattendedNow = options.bot || isUnattendedLaunch()
  // A chat that already has a session saved in the person's own Qwen folder (or predates this feature) never moves to a profile: the managed folder holds no history to resume.
  const first = (): EndpointProfileSessionBinding => ({
    profileId: options.hasSession ? null : (selected ?? null),
    unattended: unattendedNow
  })
  const bound = options.sessionId
    ? await bindEndpointProfileSession(options.sessionId, first)
    : { binding: first() }
  if (bound.notice) {
    options.logger?.warn(bound.notice, { scope: 'endpoint-profiles', agent })
  }
  const binding = bound.binding
  if (binding === null) {
    return {}
  }
  if (binding.profileId === null) {
    return {}
  }
  const { env, notice } = await endpointProfileLaunchEnv(agent, settings, {
    unattended: binding.unattended || unattendedNow,
    profileId: binding.profileId,
    env: options.env
  })
  if (notice) {
    options.logger?.warn(notice, { scope: 'endpoint-profiles', agent })
  }
  return env
}
