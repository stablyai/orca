import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import { ULTRACODE_EFFORT } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
  harnessSwitchModelLabel,
  type AgentSessionChangeOrigin,
  type AgentSessionPendingModelChange
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { codexModelProviderKey } from '#shared/agent-session/options/model-catalog/codex-provider-model'

export type LaunchOptionsStageTarget = {
  expectedHomeKey?: string
  sessionId: string
  targetSelection: StructuredAgentSessionTargetSelection | null
}

// Consecutive picks keep the model the last turn ran on, so picking it again undoes the switch.
function modelPick(
  record: AgentSessionRecord,
  toModel: string | undefined,
  at: number
): AgentSessionPendingModelChange {
  const prior = record.lastModelPick
  const current = record.options?.model
  const fromModel =
    prior && prior.toModel === current && prior.changedBy.at > (record.lastTurn?.at ?? 0)
      ? prior.fromModel
      : current
  return { fromModel, toModel, changedBy: { at } }
}

// The desktop app names only its surface; a plugin, bot or CLI call must not count as a person.
const isPersonsPick = ({ by, via }: AgentSessionChangeOrigin): boolean =>
  by ? by.kind === 'device' : via === 'composer' || via === 'settings'

export function replaceAgentSessionRecordOptions(
  record: AgentSessionRecord,
  replacement: AgentSessionOptionsReplacement
): AgentSessionRecord {
  const { lease } = record
  // At rest the host is the only writer: a pick is intent the next start replays.
  const atRest = lease.claimStatus === 'released' && lease.ownerProcess === null
  if (lease.runtimeFence !== replacement.fence || (lease.claimStatus !== 'live' && !atRest)) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  const { expectedUpdatedAt: at, expectedOptions: exp } = replacement
  const stale =
    (at !== undefined && record.updatedAt !== at) ||
    (exp !== undefined && !shallowOptionsEqual(record.options ?? {}, exp))
  if (stale) {
    return record
  }
  if ('options' in replacement) {
    const { pendingModelChange: existingPending, effortPicked, ...rest } = record
    const changedBy = replacement.pendingModelChange?.changedBy
    const nextPending =
      replacement.pendingModelChange === undefined
        ? existingPending
        : (replacement.pendingModelChange ?? undefined)
    return {
      ...rest,
      options: { ...replacement.options },
      ...(replacement.effortPicked ||
      (effortPicked && replacement.options.effort === record.options?.effort)
        ? { effortPicked: true as const }
        : {}),
      ...(changedBy && isPersonsPick(changedBy)
        ? { lastModelPick: modelPick(record, replacement.options.model, changedBy.at) }
        : {}),
      ...(nextPending ? { pendingModelChange: nextPending } : {}),
      updatedAt: replacement.now
    }
  }
  return { ...record, permissionMode: replacement.permissionMode, updatedAt: replacement.now }
}

export type AtRestAgentSessionOptionsReplacement = AgentSessionOptionsReplacement & {
  expectedUpdatedAt: number
  expectedOptions: Readonly<Record<string, string>>
}

export function shallowOptionsEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>
): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((k) => left[k] === right[k])
}

export function replaceAtRestAgentSessionOptionsBatch(
  records: Map<string, AgentSessionRecord>,
  replacements: readonly AtRestAgentSessionOptionsReplacement[]
): string[] {
  const updated: string[] = []
  for (const entry of replacements) {
    const record = records.get(entry.sessionId)
    if (
      !record ||
      record.updatedAt !== entry.expectedUpdatedAt ||
      record.lease.runtimeFence !== entry.fence ||
      record.lease.claimStatus !== 'released' ||
      record.lease.ownerProcess !== null ||
      !shallowOptionsEqual(record.options ?? {}, entry.expectedOptions)
    ) {
      continue
    }
    records.set(entry.sessionId, replaceAgentSessionRecordOptions(record, entry))
    updated.push(entry.sessionId)
  }
  return updated
}

/** Saved catalog only; missing model evidence permits options without starting discovery. */
export type AgentSessionAdmissionModels = readonly AgentSessionModelOption[] | undefined

export type AgentSessionOptionPick = {
  sessionId: string
  fence: number
  key: string
  value: string
  models: AgentSessionAdmissionModels
  startupPending?: boolean
  now: number
}

export function changesCodexModelProvider(
  record: AgentSessionRecord,
  model: string | undefined
): boolean {
  return (
    record.provider === 'codex' &&
    codexModelProviderKey(model) !== codexModelProviderKey(record.options?.model)
  )
}

const codexThreadOpening = ({ lease }: AgentSessionRecord): boolean =>
  lease.claimStatus === 'reserved' || lease.claimStatus === 'live'

/** A Codex thread stays on the provider it opened on, so this chat cannot take the model. */
export function codexThreadKeepsModel(
  record: AgentSessionRecord,
  model: string | undefined
): boolean {
  return (
    changesCodexModelProvider(record, model) &&
    (record.providerHandleChain.length > 0 || codexThreadOpening(record))
  )
}

export function pickAgentSessionOption(
  record: AgentSessionRecord,
  { key, value, models: _models, startupPending, ...at }: AgentSessionOptionPick
): AgentSessionRecord {
  if (key === 'model' && changesCodexModelProvider(record, value)) {
    if (record.providerHandleChain.length > 0) {
      throw agentSessionRefusalError(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        'Start a new Codex chat to use a different model provider'
      )
    }
    if (startupPending || codexThreadOpening(record)) {
      throw agentSessionRefusalError(
        'agent_session_operation_invalid',
        { reason: 'providerStarting' },
        'Codex is starting with the model provider already selected for this chat'
      )
    }
  }
  const { ultracode, ...options } = record.options ?? {}
  // An older client turns Ultracode on by picking it as the level, over whatever was set before.
  const replaced = ultracode === undefined || (key === 'effort' && value === ULTRACODE_EFFORT)
  const next = replaceAgentSessionRecordOptions(record, {
    ...at,
    options: { ...options, ...(replaced ? {} : { ultracode }), [key]: value },
    ...(key === 'model' ? { pendingModelChange: null } : {})
  })
  if (key === 'effort') {
    return { ...next, effortPicked: true }
  }
  if (key !== 'model' || options.model === value) {
    return next
  }
  return { ...next, lastModelPick: modelPick(record, value, at.now) }
}

/** Fill only missing options for the still-current model; explicit picks always win. */
export type AgentSessionRanOptions = {
  sessionId: string
  fence: number
  model: string
  options: Readonly<Record<string, string>>
  models: AgentSessionAdmissionModels
  now: number
}

export function recordAgentSessionRanOptions(
  record: AgentSessionRecord,
  { model, options, models: _models, ...at }: AgentSessionRanOptions
): AgentSessionRecord {
  const saved = record.options ?? {}
  // These run options cannot follow a concurrent model change.
  if (saved.model !== undefined && saved.model !== model) {
    return record
  }
  const added = Object.entries({ ...options, model }).filter(
    ([key]) => key !== 'interactionMode' && saved[key] === undefined
  )
  return added.length === 0
    ? record
    : replaceAgentSessionRecordOptions(record, {
        ...at,
        options: { ...Object.fromEntries(added), ...saved }
      })
}

export type LaunchPatchMeta = {
  now: number
  by?: AgentSessionChangeOrigin
  label: (
    agent: string,
    modelId: string | undefined,
    sessionId: string,
    launchDirectory?: string | null
  ) => Promise<string | undefined>
  cache?: Map<string, string | undefined>
}

export async function buildLaunchOptionsPatch(
  r: AgentSessionRecord,
  options: Record<string, string>,
  meta: LaunchPatchMeta
): Promise<AgentSessionOptionsReplacement> {
  let pmc: AgentSessionPendingModelChange | null | undefined
  const toModel = options.model
  if (meta.by && r.options?.model !== toModel) {
    const clamp = (s?: string) => (s ? s.slice(0, 512) : undefined)
    const lbl = async (id?: string) => {
      const k = `${r.provider}\0${r.launchDirectory ?? ''}\0${id ?? ''}`
      const v = meta.cache?.has(k)
        ? meta.cache.get(k)
        : clamp(await meta.label(r.provider, id, r.sessionId, r.launchDirectory))
      meta.cache?.set(k, v)
      return v
    }
    const prev = r.pendingModelChange
    const fromModel = prev ? prev.fromModel : r.options?.model
    const [fromModelLabel, toModelLabel] = await Promise.all([
      prev ? clamp(prev.fromModelLabel) : lbl(r.options?.model),
      lbl(toModel)
    ])
    const same = fromModel === toModel || (fromModelLabel && fromModelLabel === toModelLabel)
    const nextPmc = {
      ...(fromModel && { fromModel }),
      ...(toModel && { toModel }),
      ...(fromModelLabel && { fromModelLabel }),
      ...(toModelLabel && { toModelLabel }),
      changedBy: meta.by
    }
    pmc = same ? (prev ? null : undefined) : nextPmc
  }
  const pending = pmc !== undefined ? { pendingModelChange: pmc } : {}
  return { sessionId: r.sessionId, fence: r.lease.runtimeFence, options, ...pending, now: meta.now }
}

export const buildAtRestLaunchPatch = async (
  r: AgentSessionRecord,
  options: Record<string, string>,
  expectedOptions: Readonly<Record<string, string>>,
  meta: LaunchPatchMeta
): Promise<AtRestAgentSessionOptionsReplacement> => ({
  ...(await buildLaunchOptionsPatch(r, options, meta)),
  expectedUpdatedAt: r.updatedAt,
  expectedOptions
})

export const modelSwitchStatusBody = (provider: string, p: AgentSessionPendingModelChange) => ({
  kind: 'status' as const,
  presentation: AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
  text: `Switched model from ${harnessSwitchModelLabel(provider, p.fromModel, p.fromModelLabel)} to ${harnessSwitchModelLabel(provider, p.toModel, p.toModelLabel)}`,
  harnessSwitch: { fromAgent: provider, toAgent: provider, ...p }
})
