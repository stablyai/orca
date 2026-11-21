import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { isCodexProviderModelId } from '../../../../shared/agent-session/options/model-catalog/codex-provider-model'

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
  return 'options' in replacement
    ? { ...record, options: { ...replacement.options }, updatedAt: replacement.now }
    : { ...record, permissionMode: replacement.permissionMode, updatedAt: replacement.now }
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

export function pickAgentSessionOption(
  record: AgentSessionRecord,
  { key, value, models: _models, startupPending, ...at }: AgentSessionOptionPick
): AgentSessionRecord {
  const savedModel = record.options?.model ?? ''
  if (
    record.provider === 'codex' &&
    key === 'model' &&
    value !== savedModel &&
    (isCodexProviderModelId(value) || isCodexProviderModelId(savedModel))
  ) {
    if (record.providerHandleChain.length > 0) {
      throw agentSessionRefusalError(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        'Start a new Codex chat to use a different model provider'
      )
    }
    if (
      startupPending ||
      record.lease.claimStatus === 'reserved' ||
      record.lease.claimStatus === 'live'
    ) {
      throw agentSessionRefusalError(
        'agent_session_operation_invalid',
        { reason: 'providerStarting' },
        'Codex is starting with the model provider already selected for this chat'
      )
    }
  }
  return replaceAgentSessionRecordOptions(record, {
    ...at,
    options: { ...record.options, [key]: value }
  })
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
