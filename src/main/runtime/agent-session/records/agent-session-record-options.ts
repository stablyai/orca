import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  withLegacyUltracodeEffortLifted,
  withoutChatUltracode
} from '../../../../shared/agent-session/options/claude-ultracode-saved-options'
import type { AgentSessionStoreState } from './agent-session-store-state'
import type { AgentSessionTabTable } from './agent-session-tab-table'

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

/** Closing a chat's tab ends what lasts only while it is open, so its reopen starts Ultracode off. */
function closedAgentSessionRecord(record: AgentSessionRecord): AgentSessionRecord {
  const options =
    record.provider === 'claude' && record.options
      ? withoutChatUltracode(record.options)
      : record.options
  return options === record.options ? record : { ...record, options }
}

/** Open: shown in a tab, or kept running in the background; a person closed any other chat. */
export function isAgentSessionOpen(tabs: AgentSessionTabTable, sessionId: string): boolean {
  return tabs.tabIdFor(sessionId) !== undefined || tabs.isInBackground(sessionId)
}

/** A reserve over an existing chat keeps Ultracode only while that chat stayed open. */
export function resumedAgentSessionRecord(
  tabs: AgentSessionTabTable,
  record: AgentSessionRecord
): AgentSessionRecord {
  return isAgentSessionOpen(tabs, record.sessionId) ? record : closedAgentSessionRecord(record)
}

export function retireClosedAgentSessionOptions(
  state: AgentSessionStoreState,
  sessionId: string
): void {
  const record = state.records.get(sessionId)
  const closed = record && closedAgentSessionRecord(record)
  if (closed && closed !== record) {
    state.records.set(sessionId, closed)
  }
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
  now: number
}

export function pickAgentSessionOption(
  record: AgentSessionRecord,
  { key, value, models: _models, ...at }: AgentSessionOptionPick
): AgentSessionRecord {
  const saved = record.options ?? {}
  let options = { ...saved, [key]: value }
  if (record.provider === 'claude') {
    if (key === 'ultracode') {
      options = { ...withLegacyUltracodeEffortLifted(saved), ultracode: value }
    } else if (key === 'effort' && value === 'ultracode') {
      // Keep the alias until the next effort pick, so a legacy preset can be turned off.
      options = { ...withoutChatUltracode(saved), effort: value }
    } else if (key === 'effort' && saved.effort === 'ultracode') {
      options.ultracode = 'false'
    }
  }
  return replaceAgentSessionRecordOptions(record, {
    ...at,
    options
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
