import {
  endpointProfileSupportsAgent,
  isEndpointProfileAgent,
  PI_ENDPOINT_PROFILE_ENV
} from '#shared/endpoint-profiles/endpoint-profile-types'
import type {
  EndpointProfile,
  EndpointProfileActiveIds
} from '#shared/endpoint-profiles/endpoint-profile-types'
import {
  bindEndpointProfileSession,
  type EndpointProfileSessionBinding,
  noteEndpointProfileSessionKeyed,
  readEndpointProfileSessionBinding,
  terminalEndpointProfileBindingKey
} from './endpoint-profile-session-binding'
import { endpointProfilePicker, type EndpointProfilePicker } from './endpoint-profile-model-picker'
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
  /** The profile the env belongs to, for a model picker. Never holds the key. */
  profile?: EndpointProfilePicker
}

const NONE: EndpointProfileLaunchEnv = { env: {} }

/** Pi gets the profile through Orca's extension (`pi-endpoint-profile.ts`), which takes the key out of the environment its commands inherit. */
function piEnv(profile: EndpointProfile): EndpointProfileLaunchEnv {
  if (profile.protocol !== 'openai') {
    return { env: {}, notice: `"${profile.label}" is not OpenAI-compatible, so Pi cannot use it.` }
  }
  const picker = endpointProfilePicker(profile)
  const model = picker.defaultModel ?? picker.models[0]
  if (!model) {
    return { env: {}, notice: `Test "${profile.label}" first so Orca knows its models.` }
  }
  return {
    profile: picker,
    env: {
      [PI_ENDPOINT_PROFILE_ENV.name]: profile.label,
      [PI_ENDPOINT_PROFILE_ENV.baseUrl]: profile.baseUrl,
      [PI_ENDPOINT_PROFILE_ENV.apiKey]: profile.apiKey,
      [PI_ENDPOINT_PROFILE_ENV.models]: JSON.stringify(
        picker.models.includes(model) ? picker.models : [model, ...picker.models]
      ),
      [PI_ENDPOINT_PROFILE_ENV.model]: model
    }
  }
}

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
      ? { env: { QWEN_CONFIG_DIR: home, QWEN_HOME: home }, profile: endpointProfilePicker(profile) }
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
  const profileInfo = endpointProfilePicker(profile)
  const model = profileInfo.defaultModel
  return {
    profile: profileInfo,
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

/** The env for a new `agent` session on this host. Qwen Code gets QWEN_CONFIG_DIR pointing at a managed folder; Claude Code gets the endpoint variables; Pi gets its extension's. All are built from the sealed key in main only. Never throws: a profile that is gone or cannot be opened leaves the agent on its own configuration. */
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
    (isEndpointProfileAgent(agent) ? settings?.activeEndpointProfileIds?.[agent] : undefined)
  if (!id || !isEndpointProfileAgent(agent)) {
    return NONE
  }
  const generation = agent === 'qwen-code' ? qwenEndpointProfileHomeGeneration(id) : 0
  let profile: EndpointProfile | undefined
  try {
    profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
  } catch {
    return {
      env: {},
      notice: 'The selected endpoint profile could not be opened on this computer.'
    }
  }
  if (!profile || !endpointProfileSupportsAgent(profile, agent)) {
    return { env: {}, notice: 'The selected endpoint profile is no longer available.' }
  }
  if ((options.unattended ?? isUnattendedLaunch()) && profile.allowAutomations !== true) {
    return NONE
  }
  if (agent === 'claude') {
    return claudeCodeEnv(profile)
  }
  return agent === 'pi' ? piEnv(profile) : qwenCodeEnv(profile, options.env, generation)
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
    env?: Record<string, string | undefined>
    logger?: { warn: (message: string, fields: { scope: string; agent: string }) => void }
  }
): Promise<Record<string, string>> {
  const selected = isEndpointProfileAgent(agent)
    ? settings?.activeEndpointProfileIds?.[agent]
    : undefined
  const unattendedNow = options.bot || isUnattendedLaunch()
  const withheld = (error: unknown): Record<string, string> => {
    // Without its binding read and noted, nothing could later tell this process holds a key.
    options.logger?.warn(`The chat launches without its endpoint profile: ${String(error)}`, {
      scope: 'endpoint-profiles',
      agent
    })
    return {}
  }
  let binding: EndpointProfileSessionBinding
  try {
    binding = options.sessionId
      ? await bindEndpointProfileSession(options.sessionId, () => ({
          profileId: selected ?? null,
          unattended: unattendedNow
        }))
      : { profileId: selected ?? null, unattended: unattendedNow }
  } catch (error) {
    return withheld(error)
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
  if (options.sessionId && Object.keys(env).length > 0) {
    try {
      await noteEndpointProfileSessionKeyed(options.sessionId)
    } catch (error) {
      return withheld(error)
    }
  }
  return env
}

/** Whether the chat's running process holds the key of a profile its owner has since closed to
 *  automations (or removed), so an automation must not send it a prompt. */
export function chatHoldsProfileClosedToAutomations(sessionId: string): Promise<boolean> {
  return bindingHoldsProfileClosedToAutomations(sessionId)
}

/** The same for a terminal, by the profile its spawn env got. */
export function terminalHoldsProfileClosedToAutomations(ptyId: string): Promise<boolean> {
  return bindingHoldsProfileClosedToAutomations(terminalEndpointProfileBindingKey(ptyId))
}

async function bindingHoldsProfileClosedToAutomations(key: string): Promise<boolean> {
  try {
    const binding = await readEndpointProfileSessionBinding(key)
    const held = binding?.keyed
      ? [binding.profileId, ...(binding.earlierProfileIds ?? [])].filter((id) => id !== null)
      : []
    if (held.length === 0) {
      return false
    }
    const profiles = await readEndpointProfiles()
    return held.some(
      (id) => profiles.find((candidate) => candidate.id === id)?.allowAutomations !== true
    )
  } catch {
    return true
  }
}
