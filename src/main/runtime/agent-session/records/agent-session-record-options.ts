import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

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

/** Saved catalog only; missing model evidence permits options without starting discovery. */
export type AgentSessionAdmissionModels = readonly AgentSessionModelOption[] | undefined

export type AgentSessionOptionPick = {
  sessionId: string
  fence: number
  key: string
  value: string
  models: AgentSessionAdmissionModels
  now: number
}

export function pickAgentSessionOption(
  record: AgentSessionRecord,
  { key, value, models: _models, ...at }: AgentSessionOptionPick
): AgentSessionRecord {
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

/** Merges only bot-owned launch keys onto the live committed record inside the store transaction,
 *  preserving concurrent non-bot option updates (e.g. interactionMode, personality) at the same fence
 *  and stamping the durably applied bot launch revision. */
export type AgentSessionBotLaunchOptionsMerge = {
  sessionId: string
  fence: number
  provider: string
  location: AgentSessionExecutionLocation
  seed: Readonly<Record<string, string>>
  /** Provider-registered keys resolved by the host for the provider this transaction checks. */
  ownedKeys: readonly string[]
  botLaunchRevision: number
  now: number
}

export function mergeAgentSessionBotLaunchOptions(
  record: AgentSessionRecord,
  merge: AgentSessionBotLaunchOptionsMerge
): AgentSessionRecord {
  const { lease } = record
  const atRest = lease.claimStatus === 'released' && lease.ownerProcess === null
  if (lease.runtimeFence !== merge.fence || (lease.claimStatus !== 'live' && !atRest)) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  if (
    record.provider !== merge.provider ||
    !agentSessionExecutionLocationsEqual(record.location, merge.location)
  ) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'replaySuperseded'
    })
  }
  const appliedRevision = record.botLaunchRevision ?? 0
  if (appliedRevision > merge.botLaunchRevision) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', {
      reason: 'replaySuperseded'
    })
  }
  // A duplicate writer must preserve manual chat picks made after this revision applied.
  if (appliedRevision === merge.botLaunchRevision) {
    return record
  }
  const options = { ...record.options }
  for (const key of merge.ownedKeys) {
    const target = merge.seed[key]
    if (target === undefined) {
      delete options[key]
    } else {
      options[key] = target
    }
  }
  return {
    ...record,
    options: Object.keys(options).length ? options : undefined,
    botLaunchRevision: merge.botLaunchRevision,
    updatedAt: merge.now
  }
}
