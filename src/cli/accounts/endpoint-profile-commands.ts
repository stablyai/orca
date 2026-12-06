import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { ENDPOINT_PROFILE_PRESETS } from '../../shared/endpoint-profiles/endpoint-profile-presets'
import {
  ENDPOINT_PROFILE_AGENTS,
  ENDPOINT_PROFILE_API_KEY_MAX_LENGTH,
  ENDPOINT_PROFILE_PROTOCOLS,
  type EndpointProfileAddInput,
  type EndpointProfileAgent,
  type EndpointProfileProtocol,
  type EndpointProfilesState
} from '../../shared/endpoint-profiles/endpoint-profile-types'

function stringFlag(ctx: HandlerContext, name: string): string | undefined {
  const value = ctx.flags.get(name)
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new RuntimeClientError('invalid_argument', `Missing a value for --${name}.`)
  }
  return value
}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  const match = allowed.find((candidate) => candidate === value)
  if (!match) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unsupported --${name} "${value}". Use ${allowed.map((item) => `"${item}"`).join(' or ')}.`
    )
  }
  return match
}

function addInputFromFlags(ctx: HandlerContext): Omit<EndpointProfileAddInput, 'apiKey'> {
  const presetFlag = stringFlag(ctx, 'preset')
  const protocolFlag = stringFlag(ctx, 'protocol')
  const baseUrlFlag = stringFlag(ctx, 'base-url')
  const labelFlag = stringFlag(ctx, 'label')
  const agentFlag = stringFlag(ctx, 'agent')
  const agents =
    agentFlag !== undefined
      ? [
          ...new Set(
            agentFlag
              .split(REPEATED_FLAG_SEPARATOR)
              .map((agent) => oneOf('agent', agent, ENDPOINT_PROFILE_AGENTS))
          )
        ]
      : undefined

  if (presetFlag !== undefined) {
    if (protocolFlag !== undefined || baseUrlFlag !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--preset sets the protocol and base URL; drop --protocol and --base-url, or omit --preset.'
      )
    }
    const preset = ENDPOINT_PROFILE_PRESETS.find((candidate) => candidate.id === presetFlag)
    if (!preset) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown preset "${presetFlag}". Presets: ${ENDPOINT_PROFILE_PRESETS.map((item) => item.id).join(', ')}.`
      )
    }
    return {
      label: labelFlag ?? preset.label,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      presetId: preset.id,
      agents: agents ?? preset.agents
    }
  }
  if (protocolFlag === undefined || baseUrlFlag === undefined || labelFlag === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --preset <id>, or --protocol openai|anthropic with --base-url and --label.'
    )
  }
  const protocol: EndpointProfileProtocol = oneOf(
    'protocol',
    protocolFlag,
    ENDPOINT_PROFILE_PROTOCOLS
  )
  return { label: labelFlag, protocol, baseUrl: baseUrlFlag, agents: agents ?? [] }
}

async function callProfileMethod(
  ctx: HandlerContext,
  method: string,
  params?: EndpointProfileAddInput | { id: string }
): Promise<RuntimeRpcSuccess<EndpointProfilesState>> {
  rejectRemoteSelectionFlags(
    ctx.flags,
    '`orca account profile`. Run it on the host whose profiles you want to manage.'
  )
  try {
    return params === undefined
      ? await ctx.client.call<EndpointProfilesState>(method)
      : await ctx.client.call<EndpointProfilesState>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server cannot store endpoint profiles yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

function agentsText(agents: readonly EndpointProfileAgent[]): string {
  return agents.length > 0 ? agents.join(', ') : 'no agents'
}

function formatProfiles(state: EndpointProfilesState): string {
  if (state.unreadable) {
    return 'Orca cannot read the saved endpoint profiles on this host.'
  }
  if (state.profiles.length === 0) {
    return 'No endpoint profiles on this host.'
  }
  return state.profiles
    .map(
      (profile) =>
        `${profile.id}  ${profile.label}  [${profile.protocol}]  ${profile.baseUrl}  key ${profile.keyHint ?? 'saved'}  (${agentsText(profile.agents)})`
    )
    .join('\n')
}

export const ENDPOINT_PROFILE_HANDLERS: Record<string, CommandHandler> = {
  'account profile add': async (ctx) => {
    const input = addInputFromFlags(ctx)
    if (ctx.flags.get('api-key-stdin') !== true) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --api-key-stdin and pipe the key on stdin; keys are never taken from arguments.'
      )
    }
    const apiKey = await readApiKeyFromStdin({
      name: 'an API key',
      pipeExample: 'printf %s "$API_KEY" | orca account profile add --preset <id> --api-key-stdin',
      maxLength: ENDPOINT_PROFILE_API_KEY_MAX_LENGTH
    })
    const result = await callProfileMethod(ctx, 'accounts.endpointProfileAdd', { ...input, apiKey })
    printResult(result, ctx.json, formatProfiles)
  },
  'account profile list': async (ctx) => {
    printResult(
      await callProfileMethod(ctx, 'accounts.endpointProfilesState'),
      ctx.json,
      formatProfiles
    )
  },
  'account profile rm': async (ctx) => {
    const id = stringFlag(ctx, 'id')
    if (!id) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the profile id from `orca account profile list`.'
      )
    }
    printResult(
      await callProfileMethod(ctx, 'accounts.endpointProfileRemove', { id }),
      ctx.json,
      formatProfiles
    )
  }
}
