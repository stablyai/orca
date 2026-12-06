import type {
  EndpointProfile,
  EndpointProfileActiveIds
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import { prepareQwenEndpointProfileHome } from './endpoint-profile-qwen-home'
import { readEndpointProfiles } from './endpoint-profile-store'
import { isUnattendedLaunch } from './unattended-launch-scope'

export type EndpointProfileLaunchSettings = { activeEndpointProfileIds?: EndpointProfileActiveIds }

export type EndpointProfileLaunchEnv = {
  env: Record<string, string>
  /** Why the agent starts on its own configuration; safe to show, never names the key. */
  notice?: string
}

const NONE: EndpointProfileLaunchEnv = { env: {} }

async function qwenCodeEnv(profile: EndpointProfile): Promise<EndpointProfileLaunchEnv> {
  if (profile.protocol !== 'openai') {
    return {
      env: {},
      notice: `"${profile.label}" is not OpenAI-compatible, so Qwen Code cannot use it.`
    }
  }
  try {
    const home = await prepareQwenEndpointProfileHome(profile)
    return typeof home === 'string'
      ? { env: { QWEN_CONFIG_DIR: home } }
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
  options: { unattended?: boolean } = {}
): Promise<EndpointProfileLaunchEnv> {
  const id = agent === 'qwen-code' ? settings?.activeEndpointProfileIds?.[agent] : undefined
  if (!id) {
    return NONE
  }
  let profile: EndpointProfile | undefined
  try {
    profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
  } catch {
    return {
      env: {},
      notice: 'The selected endpoint profile could not be opened on this computer.'
    }
  }
  if (!profile || !profile.agents.includes('qwen-code')) {
    return { env: {}, notice: 'The selected endpoint profile is no longer available.' }
  }
  if ((options.unattended ?? isUnattendedLaunch()) && profile.allowAutomations !== true) {
    return NONE
  }
  return qwenCodeEnv(profile)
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

/** The profile env for a chat launch, logging why it was skipped; `bot` marks the chat unattended. */
export async function chatEndpointProfileEnv(
  agent: string,
  settings: EndpointProfileLaunchSettings | undefined,
  options: {
    bot: boolean
    logger?: { warn: (message: string, fields: { scope: string; agent: string }) => void }
  }
): Promise<Record<string, string>> {
  const { env, notice } = await endpointProfileLaunchEnv(
    agent,
    settings,
    options.bot ? { unattended: true } : {}
  )
  if (notice) {
    options.logger?.warn(notice, { scope: 'endpoint-profiles', agent })
  }
  return env
}
