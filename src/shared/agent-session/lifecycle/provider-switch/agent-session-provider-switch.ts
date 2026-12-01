import type { AgentSessionAccountHome } from '../accounts/agent-session-account-home'
import { isAgentSessionAccountHome } from '../accounts/agent-session-account-home'
import {
  decodePersistedAgentSessionProviderHandleChain,
  type PersistedAgentSessionProviderHandleLink,
  type StructuredAgentId
} from '../provider-handles/agent-session-provider-handle'
import { isStructuredAgentId } from '../provider-handles/agent-session-provider-handle-encoding'
import {
  isAgentSessionProviderContextBoundary,
  type AgentSessionProviderContextBoundary
} from '../../conversation-context/agent-session-provider-context'

export const AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION = 'harness-switched' as const

const MAX_OPTION_KEY_OR_VALUE = 512
const MAX_OPTIONS_COUNT = 32
const MAX_DIVIDER_ID_LENGTH = 256

/** A harness switch requested while the current harness still owes work. Applied as soon as the
 *  running turn settles, before the next or queued turn starts. */
export type AgentSessionPendingProviderSwitch = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  fromProvider: StructuredAgentId
  requestedAt: number
}

/** Records that this chat switched harnesses with prior history, so the next ordinary turn carries
 *  budgeted conversation context into the new harness until accepted. */
export type AgentSessionProviderHandoff = {
  fromProvider: StructuredAgentId
  toProvider: StructuredAgentId
  switchedAt: number
  /** Deterministic clientMessageId of the inline divider written for this switch, reused if the
   *  user switches again before sending so no duplicate dividers pile up. */
  dividerItemId?: string
  /** Original provider's handle chain held until the target accepts a turn, so switching back
   *  before sending restores the native session without losing context or colliding. */
  previousHandleChain?: PersistedAgentSessionProviderHandleLink[]
  previousContextBoundary?: AgentSessionProviderContextBoundary
  contextRequired: true
}

/** Public wire summary of a pending harness switch; omits host accountHome paths. */
export type AgentSessionPendingProviderSwitchSummary = {
  agent: StructuredAgentId
  model?: string
  effort?: string
  fastMode?: string
  serviceTier?: string
}

/** Structured metadata on an inline harness-switched status row in the journal and transcript. */
export type AgentSessionHarnessSwitchRow = {
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  toModel?: string
}

export type AgentSessionProviderSwitchFields = {
  /** Staged target harness while the current harness finishes a running turn. */
  pendingProviderSwitch?: AgentSessionPendingProviderSwitch
  /** Pending conversation context handoff after switching harnesses with prior history. */
  providerHandoff?: AgentSessionProviderHandoff
}

export type AgentSessionSwitchProviderResult = {
  agent: StructuredAgentId
  applied: 'immediate' | 'pending' | 'unchanged'
  options: Record<string, string>
}

export function isAgentSessionOptions(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value)
  return (
    entries.length <= MAX_OPTIONS_COUNT &&
    entries.every(
      ([k, v]) =>
        typeof k === 'string' &&
        k.length > 0 &&
        k.length <= MAX_OPTION_KEY_OR_VALUE &&
        typeof v === 'string' &&
        v.length > 0 &&
        v.length <= MAX_OPTION_KEY_OR_VALUE
    )
  )
}

export function isAgentSessionPendingProviderSwitch(
  value: unknown
): value is AgentSessionPendingProviderSwitch {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const pending = value as Partial<AgentSessionPendingProviderSwitch>
  return (
    isStructuredAgentId(pending.provider) &&
    isAgentSessionAccountHome(pending.accountHome) &&
    isStructuredAgentId(pending.fromProvider) &&
    Number.isSafeInteger(pending.requestedAt) &&
    (pending.options === undefined || isAgentSessionOptions(pending.options)) &&
    (pending.permissionMode === undefined ||
      (typeof pending.permissionMode === 'string' &&
        pending.permissionMode.length > 0 &&
        pending.permissionMode.length <= MAX_OPTION_KEY_OR_VALUE))
  )
}

export function isAgentSessionProviderHandoff(
  value: unknown
): value is AgentSessionProviderHandoff {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const handoff = value as Partial<AgentSessionProviderHandoff>
  return (
    isStructuredAgentId(handoff.fromProvider) &&
    isStructuredAgentId(handoff.toProvider) &&
    Number.isSafeInteger(handoff.switchedAt) &&
    handoff.contextRequired === true &&
    (handoff.dividerItemId === undefined ||
      (typeof handoff.dividerItemId === 'string' &&
        handoff.dividerItemId.length > 0 &&
        handoff.dividerItemId.length <= MAX_DIVIDER_ID_LENGTH)) &&
    (handoff.previousHandleChain === undefined ||
      decodePersistedAgentSessionProviderHandleChain(handoff.previousHandleChain) !== null) &&
    (handoff.previousContextBoundary === undefined ||
      isAgentSessionProviderContextBoundary(handoff.previousContextBoundary))
  )
}

export function pendingProviderSwitchSummary(
  pending: AgentSessionPendingProviderSwitch | undefined
): AgentSessionPendingProviderSwitchSummary | undefined {
  if (!pending) {
    return undefined
  }
  return {
    agent: pending.provider,
    ...(pending.options?.model ? { model: pending.options.model } : {}),
    ...(pending.options?.effort ? { effort: pending.options.effort } : {}),
    ...(pending.options?.fastMode ? { fastMode: pending.options.fastMode } : {}),
    ...(pending.options?.serviceTier ? { serviceTier: pending.options.serviceTier } : {})
  }
}

export function agentSessionPendingProviderSwitchEqual(
  a: AgentSessionPendingProviderSwitchSummary | undefined,
  b: AgentSessionPendingProviderSwitchSummary | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.agent === b.agent &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.fastMode === b.fastMode &&
    a.serviceTier === b.serviceTier
  )
}

export function hasValidOptionalProviderSwitchFields(record: {
  pendingProviderSwitch?: unknown
  providerHandoff?: unknown
}): boolean {
  return (
    (record.pendingProviderSwitch === undefined ||
      isAgentSessionPendingProviderSwitch(record.pendingProviderSwitch)) &&
    (record.providerHandoff === undefined || isAgentSessionProviderHandoff(record.providerHandoff))
  )
}

export function isAgentSessionHarnessSwitchRow(
  value: unknown
): value is AgentSessionHarnessSwitchRow {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const row = value as Partial<AgentSessionHarnessSwitchRow>
  return (
    isStructuredAgentId(row.fromAgent) &&
    isStructuredAgentId(row.toAgent) &&
    (row.toModel === undefined ||
      (typeof row.toModel === 'string' &&
        row.toModel.length > 0 &&
        row.toModel.length <= MAX_OPTION_KEY_OR_VALUE))
  )
}
