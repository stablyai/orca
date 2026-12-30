import type { AgentSessionOptionChoice } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { effectiveServiceTier } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { effectiveCyberAccessProgram } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-cyber-access-program'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentSessionOptionModels } from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-models'
import {
  CODEX_DEFAULT_SERVICE_TIER,
  codexFastModeOfServiceTier,
  codexFastModeSupport,
  codexFastServiceTier,
  readCodexCyberAccessPrograms,
  readCodexServiceTiers
} from './codex-structured-service-tier'
import {
  applyCodexConfiguredLaunchDefaults,
  readCodexConfiguredLaunchDefaults
} from '../launch/codex-configured-launch-defaults'
import { parseCodexModelId } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { readCodexProviderModels } from './codex-configured-provider-models'

const MODEL_PAGE_LIMIT = 100
const MAX_MODEL_PAGES = 20

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function effortLabel(value: string): string {
  return value === 'xhigh'
    ? 'Extra high'
    : value === 'minimal'
      ? 'Minimal'
      : `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

function effortChoice(value: unknown): AgentSessionOptionChoice | null {
  const row = record(value)
  const effort = text(row?.reasoningEffort)
  if (!effort) {
    return null
  }
  const description = text(row?.description)
  return {
    value: effort,
    label: effortLabel(effort),
    ...(description ? { description } : {})
  }
}

function modelOption(value: unknown): AgentSessionModelOption | null {
  const row = record(value)
  if (!row) {
    return null
  }
  const id = text(row.model) ?? text(row.id)
  const label = text(row.displayName) ?? id
  if (!id || !label || row.hidden === true) {
    return null
  }
  const description = text(row.description)
  const defaultEffort = text(row.defaultReasoningEffort)
  const efforts = Array.isArray(row.supportedReasoningEfforts)
    ? row.supportedReasoningEfforts
        .map(effortChoice)
        .filter((choice): choice is AgentSessionOptionChoice => choice !== null)
    : []
  const serviceTiers = readCodexServiceTiers(row)
  const cyberAccessPrograms = readCodexCyberAccessPrograms(row)
  return {
    id,
    label,
    ...(description ? { description } : {}),
    isDefault: row.isDefault === true,
    ...(defaultEffort ? { defaultEffort } : {}),
    declaredDefaultEffort: defaultEffort ?? null,
    efforts,
    ...(!Array.isArray(row.supportedReasoningEfforts) ||
    efforts.length !== row.supportedReasoningEfforts.length
      ? { effortsKnown: false as const }
      : {}),
    ...(serviceTiers
      ? { serviceTiers, supportsFastMode: codexFastServiceTier({ serviceTiers }) !== undefined }
      : {}),
    ...(cyberAccessPrograms !== undefined ? { cyberAccessPrograms } : {})
  }
}

export type CodexSessionOptionCatalog = AgentSessionOptionsResult

export type CodexModelCatalogListing = {
  models: AgentSessionModelOption[]
  complete?: boolean
  canPersistVerification?: false
  usesLocalModelCatalog?: true
  /** What still runs while OpenAI is signed out. */
  signedOutModels?: AgentSessionModelOption[]
  configured?: { model?: string; effort?: string; serviceTier?: string }
  /** Retain installed tiers when the current child's model row overrides its controls. */
  listedServiceTiers?: readonly string[]
}

export type CodexModelPages = {
  models: AgentSessionModelOption[]
  /** False when a page was malformed, a row unreadable, or the page cap cut the listing short. */
  complete: boolean
}

/** Pages `model/list` (hidden rows excluded) through any transport's request. */
export async function listCodexModelPages(
  request: (params: Record<string, unknown>) => Promise<unknown>
): Promise<CodexModelPages> {
  const models: AgentSessionModelOption[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  let complete = true
  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const response = record(
      await request({
        limit: MODEL_PAGE_LIMIT,
        includeHidden: false,
        ...(cursor ? { cursor } : {})
      })
    )
    if (!Array.isArray(response?.data)) {
      complete = false
    }
    const rows = Array.isArray(response?.data) ? response.data : []
    for (const row of rows) {
      const parsed = modelOption(row)
      if (!parsed && record(row)?.hidden !== true) {
        complete = false
      }
      if (parsed && !seen.has(parsed.id)) {
        seen.add(parsed.id)
        models.push(parsed)
      }
    }
    if (
      response?.nextCursor !== null &&
      response?.nextCursor !== undefined &&
      !text(response.nextCursor)
    ) {
      complete = false
    }
    cursor = text(response?.nextCursor)
    if (!cursor) {
      break
    }
  }
  return { models, complete: complete && cursor === null }
}

export async function fetchCodexModelCatalogListing(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  timeoutMs?: number | null
  deadlineMs?: number
  cwd?: string
  modelProfileFiles?: readonly string[]
  /** What Codex reads its providers' keys from. */
  env?: NodeJS.ProcessEnv
  operation?: StructuredAgentResolutionOperation
  publish?: (listing: CodexModelCatalogListing) => void
}): Promise<CodexModelCatalogListing> {
  const deadline = Math.min(
    input.operation?.deadline ?? Infinity,
    input.deadlineMs === undefined ? Infinity : Date.now() + input.deadlineMs
  )
  const remainingTimeout = (): number | null | undefined => {
    assertStructuredAgentResolutionCurrent(input.operation)
    if (!Number.isFinite(deadline)) {
      return input.timeoutMs
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new Error('codex model listing deadline exceeded')
    }
    return Math.min(remaining, input.timeoutMs ?? remaining)
  }
  const { models: parsedModels, complete } = await listCodexModelPages((params) =>
    input.connection
      .request('model/list', params, { timeoutMs: remainingTimeout() })
      .then((response) => {
        assertStructuredAgentResolutionCurrent(input.operation)
        return response
      })
  )
  assertStructuredAgentResolutionCurrent(input.operation)
  if (parsedModels.length > 0) {
    input.publish?.({ models: parsedModels, complete: false })
  }
  const configured = await readCodexConfiguredLaunchDefaults(
    input.connection,
    remainingTimeout(),
    input.cwd
  )
  const providerModels =
    configured?.modelProviders && input.modelProfileFiles
      ? await readCodexProviderModels(
          input.modelProfileFiles,
          configured.modelProviders,
          configured.ownProvider
        )
      : []
  assertStructuredAgentResolutionCurrent(input.operation)
  const models = applyCodexConfiguredLaunchDefaults(
    [
      ...parsedModels,
      ...providerModels.filter(({ id }) => !parsedModels.some((listed) => listed.id === id))
    ],
    configured
  )
  // No prototype: a key may be named like a built-in property.
  const env: NodeJS.ProcessEnv = Object.assign(Object.create(null), input.env)
  const runsSignedOut = (id: string): boolean => {
    // A plain id runs on the provider Codex starts on.
    const named = providerModels.some((row) => row.id === id) && parseCodexModelId(id).provider
    const key = configured?.signedOutProviders?.get(named || (configured.ownProvider ?? ''))
    return key ? Boolean(readEnvironmentVariable(env, key)?.trim()) : key === null
  }
  if (models.length === 0) {
    return { models, complete: false }
  }
  return {
    models,
    complete: complete && configured !== null,
    ...(configured?.authCredentialStore && configured.authCredentialStore !== 'file'
      ? { canPersistVerification: false }
      : {}),
    signedOutModels: models.filter(({ id }) => runsSignedOut(id)),
    ...(configured?.usesLocalModelCatalog ? { usesLocalModelCatalog: true as const } : {}),
    ...(configured
      ? {
          configured: {
            ...(configured.model ? { model: configured.model } : {}),
            ...(configured.effort ? { effort: configured.effort } : {}),
            ...(configured.serviceTier ? { serviceTier: configured.serviceTier } : {})
          }
        }
      : {})
  }
}

export function composeCodexSessionOptionCatalog(
  listing: CodexModelCatalogListing,
  input: {
    current: { model?: string; effort?: string; serviceTier?: string; cyberAccessProgram?: string }
    reportedServiceTier?: string | null
    reportedServiceTierKnown?: boolean
  }
): CodexSessionOptionCatalog {
  const models = structuredAgentSessionOptionModels(
    'codex',
    applyCodexConfiguredLaunchDefaults(
      listing.models,
      listing.configured
        ? {
            model: listing.configured.model ?? null,
            effort: listing.configured.effort ?? null,
            ...(listing.configured.serviceTier
              ? { serviceTier: listing.configured.serviceTier }
              : {})
          }
        : null
    ).map((entry) => ({ ...entry })),
    input.current.model,
    (row) => row
  )
  const model = input.current.model
  const reportedTier = input.reportedServiceTierKnown
    ? (input.reportedServiceTier ?? CODEX_DEFAULT_SERVICE_TIER)
    : undefined
  const selectedTier = input.current.serviceTier ?? reportedTier
  const activeModel = models.find((row) => row.id === model)
  const modelTiers = activeModel?.serviceTiers
  const serviceTier =
    selectedTier && modelTiers
      ? effectiveServiceTier({
          tier: selectedTier,
          modelTiers: modelTiers.map((row) => row.value),
          listedTiers:
            listing.listedServiceTiers ??
            models.flatMap((row) => row.serviceTiers?.map((tier) => tier.value) ?? []),
          reported: selectedTier === reportedTier
        })
      : selectedTier
  const cyberAccessProgram =
    input.current.cyberAccessProgram && activeModel?.cyberAccessPrograms !== undefined
      ? effectiveCyberAccessProgram({
          program: input.current.cyberAccessProgram,
          modelPrograms: activeModel.cyberAccessPrograms.map((row) => row.value)
        })
      : input.current.cyberAccessProgram
  // Older clients only read Fast; any other tier leaves their toggle unset.
  const fastMode = codexFastModeOfServiceTier(serviceTier, activeModel)
  const support = codexFastModeSupport(models)
  return {
    models,
    ...(support ? { fastModeSupport: support } : {}),
    current: {
      ...(model ? { model } : {}),
      ...(input.current.effort ? { effort: input.current.effort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(cyberAccessProgram ? { cyberAccessProgram } : {}),
      ...(fastMode !== undefined ? { fastMode } : {}),
      ...(reportedTier !== undefined && input.current.serviceTier === undefined
        ? { confirmed: fastMode === undefined ? ['serviceTier'] : ['serviceTier', 'fastMode'] }
        : {})
    }
  }
}
