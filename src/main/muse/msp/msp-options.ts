// Model catalog mapping, reasoning effort conversion, and live option mutations for Muse MSP.

import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import * as failures from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionModelEvidence } from '../../native-chat/agent-session-wire/options/structured-agent-session-model-evidence'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { MspConnection } from './msp-connection'
import { museApprovalModeForPermission } from './msp-launch'
import {
  MspRpcError,
  isMspAuthError,
  isMspRecord,
  mspModelListResultSchema,
  parseMspApprovalMode,
  type MspApprovalMode,
  type MspModelCatalogEntry,
  type MspReasoningEffort
} from './msp-protocol'

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra'
}

const VALID_EFFORTS: ReadonlySet<string> = new Set<MspReasoningEffort>([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
])

/** Contributor models may use user content for product improvement; never list them silently. */
export function isMuseContributorModel(
  entry: Pick<MspModelCatalogEntry, 'modelId' | 'displayLabel' | 'profileId'>
): boolean {
  const id = entry.modelId.toLowerCase()
  const label = entry.displayLabel.toLowerCase()
  const profile = entry.profileId?.toLowerCase() ?? ''
  return (
    id.includes('contributor') || label.includes('contributor') || profile.includes('contributor')
  )
}

function effortChoice(effort: string, description?: string | null): AgentSessionOptionChoice {
  return {
    value: effort,
    label: EFFORT_LABELS[effort] ?? effort,
    ...(description?.trim() ? { description: description.trim() } : {})
  }
}

function mergeEffortChoices(
  variants: readonly string[],
  described: NonNullable<MspModelCatalogEntry['reasoningEffortVariants']>
): AgentSessionOptionChoice[] {
  if (described.length === 0) {
    return variants.filter((tier) => VALID_EFFORTS.has(tier)).map((tier) => effortChoice(tier))
  }
  const describedByEffort = new Map<string, (typeof described)[number]>()
  for (const variant of described) {
    if (!describedByEffort.has(variant.effort)) {
      describedByEffort.set(variant.effort, variant)
    }
  }
  const seen = new Set<string>()
  const efforts: AgentSessionOptionChoice[] = []
  for (const tier of variants) {
    if (!VALID_EFFORTS.has(tier) || seen.has(tier)) {
      continue
    }
    seen.add(tier)
    efforts.push(effortChoice(tier, describedByEffort.get(tier)?.description))
  }
  for (const variant of described) {
    if (seen.has(variant.effort)) {
      continue
    }
    seen.add(variant.effort)
    efforts.push(effortChoice(variant.effort, variant.description))
  }
  return efforts
}

export function mapMuseModelCatalogEntry(entry: MspModelCatalogEntry): AgentSessionModelOption {
  const efforts = mergeEffortChoices(entry.variants ?? [], entry.reasoningEffortVariants ?? [])
  return {
    id: entry.modelId,
    label: entry.displayLabel || entry.modelId,
    ...(entry.description?.trim() ? { description: entry.description.trim() } : {}),
    isDefault: entry.isDefault === true,
    efforts,
    ...(efforts.length === 0 ? { effortsKnown: false as const } : {}),
    ...(entry.defaultReasoningEffort ? { defaultEffort: entry.defaultReasoningEffort } : {})
  }
}

export function parseMuseModelCatalog(raw: unknown): {
  entries: MspModelCatalogEntry[]
  models: AgentSessionModelOption[]
  activeModelId?: string
  defaultModelId?: string
  contextLimits: Map<string, number>
} {
  const parsed = mspModelListResultSchema.parse(raw)
  const visible = parsed.models.filter((entry) => !isMuseContributorModel(entry))
  const contextLimits = new Map<string, number>()
  let activeModelId: string | undefined
  let defaultModelId: string | undefined
  for (const entry of visible) {
    if (entry.contextLimit && entry.contextLimit > 0) {
      contextLimits.set(entry.modelId, entry.contextLimit)
    }
    if (entry.isActive) {
      activeModelId = entry.modelId
    }
    if (entry.isDefault) {
      defaultModelId = entry.modelId
    }
  }
  return {
    entries: visible,
    models: visible.map(mapMuseModelCatalogEntry),
    ...(activeModelId ? { activeModelId } : {}),
    ...(defaultModelId ? { defaultModelId } : {}),
    contextLimits
  }
}

export function buildMuseModelSelection(
  modelId: string,
  entries: readonly MspModelCatalogEntry[]
): Record<string, unknown> {
  const matched = entries.find((entry) => entry.modelId === modelId)
  return {
    modelId,
    ...(matched?.providerId ? { providerId: matched.providerId } : {}),
    ...(matched?.profileId ? { profileId: matched.profileId } : {}),
    ...(matched?.displayLabel ? { displayLabel: matched.displayLabel } : {})
  }
}

export async function applyMuseMspOption(input: {
  connection: MspConnection
  sessionId: string
  key: string
  value: string
  entries: readonly MspModelCatalogEntry[]
  modelEvidence: StructuredAgentSessionModelEvidence
  signal?: AbortSignal
}): Promise<Readonly<Record<string, string>>> {
  const { connection, sessionId, key, value, entries, signal } = input
  if (key === 'model') {
    const switched = input.modelEvidence.beginSwitch()
    await connection.command(
      'session/setModel',
      {
        sessionId,
        model: buildMuseModelSelection(value, entries)
      },
      { signal }
    )
    switched(value)
    return { model: value }
  }
  if (key === 'effort') {
    if (!VALID_EFFORTS.has(value)) {
      throw new Error(`Unsupported Muse reasoning effort: ${value}`)
    }
    await connection.command(
      'session/setReasoningEffort',
      {
        sessionId,
        reasoningEffort: value
      },
      { signal }
    )
    return { effort: value }
  }
  throw new Error(`Unsupported Muse session option: ${key}`)
}

export async function applyMuseDispatchOptions(ctx: {
  input: StructuredAgentSessionDispatchInput
  connection: MspConnection
  getCurrentOptions: () => Readonly<Record<string, string>>
  applyOption: (key: string, value: string, signal?: AbortSignal) => Promise<unknown>
  assertProcessMatches: () => void
}): Promise<boolean> {
  for (const key of ['model', 'effort'] as const) {
    const value = ctx.input.executionOptions?.[key]
    if (value && value !== ctx.getCurrentOptions()[key]) {
      try {
        await ctx.applyOption(key, value, ctx.input.signal)
      } catch (error) {
        throwIfSignalAborted(ctx.input.signal)
        if (ctx.connection.closed || (ctx.input.isCurrent && !ctx.input.isCurrent())) {
          return false
        }
        if (!(error instanceof MspRpcError)) {
          throw new AgentSessionOptionRejectedError(error)
        }
        const detail = failures.providerDiagnostic(errorMessage(error), 'person')
        if (isMspAuthError(error)) {
          const fact = failures.agentSessionFailureFact('notSignedIn', { detail })
          throw new AgentSessionOptionRejectedError(error, 'optionRejected', fact)
        }
        throw failures.withProviderDiagnostic(new AgentSessionOptionRejectedError(error), detail)
      }
      ctx.assertProcessMatches()
    }
  }
  return true
}

function verifyMuseApprovalModeResult(result: unknown, requested: MspApprovalMode): void {
  if (!isMspRecord(result)) {
    throw new Error(`Muse returned an invalid approval mode response for ${requested}`)
  }
  if (result.ok === false) {
    throw new Error(`Muse rejected approval mode ${requested}`)
  }
  if (
    result.status !== undefined &&
    result.status !== 'accepted' &&
    result.status !== 'completed'
  ) {
    throw new Error(`Muse rejected approval mode ${requested} (status: ${String(result.status)})`)
  }
  if (
    (result.status === 'accepted' && result.applyOutcome !== 'completed') ||
    (result.applyOutcome !== undefined && result.applyOutcome !== 'completed')
  ) {
    throw new Error(
      `Muse did not apply approval mode ${requested} (outcome: ${String(result.applyOutcome ?? 'missing')})`
    )
  }
  if (!('effectiveMode' in result)) {
    throw new Error(`Muse approval mode reply omitted effectiveMode for ${requested}`)
  }
  const effective = parseMspApprovalMode(result.effectiveMode)
  if (effective !== requested) {
    throw new Error(
      `Muse approval mode ${effective ?? 'unconfirmed'} does not match requested ${requested}`
    )
  }
}

export async function setMuseMspApprovalWireMode(input: {
  connection: MspConnection
  sessionId: string
  wireMode: MspApprovalMode
  signal?: AbortSignal
}): Promise<MspApprovalMode> {
  const { result } = await input.connection.command(
    'session/setApprovalMode',
    {
      sessionId: input.sessionId,
      mode: input.wireMode
    },
    { signal: input.signal }
  )
  verifyMuseApprovalModeResult(result, input.wireMode)
  return input.wireMode
}

export async function applyMuseMspApprovalMode(input: {
  connection: MspConnection
  sessionId: string
  mode: AgentChatPermissionChoice
  signal?: AbortSignal
}): Promise<MspApprovalMode | undefined> {
  const wireMode = museApprovalModeForPermission(input.mode)
  if (!wireMode) {
    return undefined
  }
  return setMuseMspApprovalWireMode({
    connection: input.connection,
    sessionId: input.sessionId,
    wireMode,
    signal: input.signal
  })
}

/** The options in force, beside the model Muse itself last reported. */
export const museOptionsReport = (model?: string, effort?: string, reportedModel?: string) => ({
  reportedOptions: buildMuseReportedOptions({ model, effort }),
  reportedModel
})

export function buildMuseReportedOptions(state: {
  model?: string
  effort?: string
}): AgentSessionOptionsResult['current'] {
  const current: Record<string, string> = {}
  if (state.model) {
    current.model = state.model
  }
  if (state.effort) {
    current.effort = state.effort
  }
  return current
}
