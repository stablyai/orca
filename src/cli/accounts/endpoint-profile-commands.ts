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
  type EndpointProfileSelectInput,
  type EndpointProfilesState,
  type EndpointProfileSummary,
  type EndpointProfileTestResult,
  type EndpointProfileUpdateInput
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
  params?:
    | EndpointProfileAddInput
    | EndpointProfileSelectInput
    | EndpointProfileUpdateInput
    | { id: string }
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

function usedByText(state: EndpointProfilesState, profile: EndpointProfileSummary): string {
  const used = ENDPOINT_PROFILE_AGENTS.filter((agent) => state.active?.[agent] === profile.id)
  return used.length > 0 ? `  [in use: ${used.join(', ')}]` : ''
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
        `${profile.id}  ${profile.label}  [${profile.protocol}]  ${profile.baseUrl}  key ${profile.keyHint ?? 'saved'}  (${agentsText(profile.agents)})${usedByText(state, profile)}`
    )
    .join('\n')
}

async function resolveProfileId(ctx: HandlerContext, reference: string): Promise<string> {
  const { result } = await callProfileMethod(ctx, 'accounts.endpointProfilesState')
  // An exact id always names its own profile, even when another profile's label equals it.
  const byId = result.profiles.filter((profile) => profile.id === reference)
  const matches =
    byId.length === 1 ? byId : result.profiles.filter((profile) => profile.label === reference)
  if (matches.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      matches.length === 0
        ? `No endpoint profile "${reference}". See \`orca account profile list\`.`
        : `Several profiles are named "${reference}"; pass an id from \`orca account profile list\`.`
    )
  }
  return matches[0].id
}

function yesNoFlag(ctx: HandlerContext, name: string): boolean | undefined {
  const value = stringFlag(ctx, name)
  return value === undefined ? undefined : oneOf(name, value, ['yes', 'no'] as const) === 'yes'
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
  },
  'account profile select': async (ctx) => {
    // Claude launches do not read endpoint profiles yet, so only Qwen Code can be selected.
    const agent = oneOf('agent', stringFlag(ctx, 'agent') ?? '', ['qwen-code'] as const)
    const reference = stringFlag(ctx, 'profile')
    if (!reference) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --profile <id|label|system>; `system` returns the agent to its own configuration.'
      )
    }
    const id = reference === 'system' ? null : await resolveProfileId(ctx, reference)
    const input: EndpointProfileSelectInput = { agent, id }
    printResult(
      await callProfileMethod(ctx, 'accounts.endpointProfileSelect', input),
      ctx.json,
      formatProfiles
    )
  },
  'account profile test': async (ctx) => {
    const reference = stringFlag(ctx, 'id')
    if (!reference) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the profile id or label from `orca account profile list`.'
      )
    }
    const result = await ctx.client.call<EndpointProfileTestResult>(
      'accounts.endpointProfileTest',
      {
        id: await resolveProfileId(ctx, reference)
      }
    )
    printResult(result, ctx.json, (outcome) =>
      outcome.ok ? `Reachable. Models: ${outcome.models.join(', ')}` : `Failed: ${outcome.error}`
    )
  },
  'account profile set': async (ctx) => {
    const reference = stringFlag(ctx, 'id')
    if (!reference) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass the profile id or label from `orca account profile list`.'
      )
    }
    const model = stringFlag(ctx, 'default-model')
    const allowAutomations = yesNoFlag(ctx, 'allow-automations')
    if (model === undefined && allowAutomations === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --default-model <model|none> and/or --allow-automations yes|no.'
      )
    }
    const input: EndpointProfileUpdateInput = {
      id: await resolveProfileId(ctx, reference),
      ...(model === undefined ? {} : { defaultModel: model === 'none' ? null : model }),
      ...(allowAutomations === undefined ? {} : { allowAutomations })
    }
    printResult(
      await callProfileMethod(ctx, 'accounts.endpointProfileUpdate', input),
      ctx.json,
      formatProfiles
    )
  }
}
