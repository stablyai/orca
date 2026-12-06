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
  /** The profile the env belongs to, for a model picker; Claude Code only. Never holds the key. */
  profile?: { id: string; models: string[]; defaultModel?: string }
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

/** An empty ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN keep an inherited credential from winning over the profile's token; Claude Code treats an empty value as unset. */
function claudeCodeEnv(profile: EndpointProfile): EndpointProfileLaunchEnv {
  if (profile.protocol !== 'anthropic') {
    return {
      env: {},
      notice: `"${profile.label}" is not Anthropic-compatible, so Claude Code cannot use it.`
    }
  }
  const model = profile.defaultModel?.trim()
  return {
    profile: { id: profile.id, models: profile.models ?? [], defaultModel: model || undefined },
    env: {
      ANTHROPIC_BASE_URL: profile.baseUrl,
      ANTHROPIC_AUTH_TOKEN: profile.apiKey,
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      // Third-party endpoints reject Anthropic's beta headers.
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
      API_TIMEOUT_MS: '600000',
      ...(model
        ? {
            ANTHROPIC_MODEL: model,
            ANTHROPIC_DEFAULT_SONNET_MODEL: model,
            ANTHROPIC_DEFAULT_OPUS_MODEL: model,
            ANTHROPIC_DEFAULT_HAIKU_MODEL: model
          }
        : {})
    }
  }
}

/** The env for a new `agent` session on this host. Qwen Code gets QWEN_CONFIG_DIR pointing at a managed folder; Claude Code gets the endpoint variables. Both are built from the sealed key in main only. Never throws: a profile that is gone or cannot be opened leaves the agent on its own configuration. */
export async function endpointProfileLaunchEnv(
  agent: string,
  settings: EndpointProfileLaunchSettings | undefined,
  options: { unattended?: boolean } = {}
): Promise<EndpointProfileLaunchEnv> {
  const id =
    agent === 'qwen-code' || agent === 'claude'
      ? settings?.activeEndpointProfileIds?.[agent]
      : undefined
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
  if (!profile || !profile.agents.some((allowed) => allowed === agent)) {
    return { env: {}, notice: 'The selected endpoint profile is no longer available.' }
  }
  if ((options.unattended ?? isUnattendedLaunch()) && profile.allowAutomations !== true) {
    return NONE
  }
  return agent === 'claude' ? claudeCodeEnv(profile) : qwenCodeEnv(profile)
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
