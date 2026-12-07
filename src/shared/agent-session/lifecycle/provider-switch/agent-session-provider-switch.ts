import type { AgentSessionAccountHome } from '../accounts/agent-session-account-home'
import { isAgentSessionProviderSwitchReleased } from './agent-session-provider-switch-release'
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
  /** Account home associated with `previousHandleChain`; prevents restoring onto a different account. */
  previousAccountHome?: AgentSessionAccountHome
  /** Operation ID of the `providerContextBoundary` minted by this switch; mismatch proves a newer `/clear`. */
  switchBoundaryOperationId?: string
  contextRequired: true
}

/** Structured metadata on an inline harness-switched status row in the journal and transcript. */
export type AgentSessionHarnessSwitchRow = {
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  toModel?: string
}

/** Record-owned switch divider derived into journal pages so switch commit stays single-store. */
export type AgentSessionProviderSwitchDivider = {
  id: string
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  toModel?: string
  /** Public journal context epoch where the switch occurred. */
  epoch: string
  /** Last journal sequence before the switched submission so the divider renders right above it. */
  anchorSequence: number
  observedAt: number
}

export const MAX_PROVIDER_SWITCH_DIVIDERS = 500

export type AgentSessionProviderSwitchFields = {
  /** Pending conversation context handoff after switching harnesses with prior history. */
  providerHandoff?: AgentSessionProviderHandoff
  /** Runtime fence stamped at the most recent provider switch commit; rejects stale pre-switch options. */
  providerSwitchedAtFence?: number
  /** Committed harness switch dividers owned by this record and projected into rendered history. */
  providerSwitchDividers?: AgentSessionProviderSwitchDivider[]
}

function isProviderSwitchObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

/** The options a queued card's turn runs with. While picks apply, a pick's own options decide (an
 *  empty set: none). Otherwise the card's own, unless its saved `optionsAgent` differs from the
 *  chat's current agent (legacy untagged cards drop stale options once the chat has switched). */
export function queuedCardTurnOptions<T extends Readonly<Record<string, string>>>(
  card: {
    readonly options?: T | null
    readonly optionsAgent?: string
    readonly targetSelection?: { readonly agent: string; readonly options?: T }
  },
  picksApply: boolean | undefined = isAgentSessionProviderSwitchReleased(),
  chat?: { readonly provider?: string; readonly providerSwitchedAtFence?: number }
): T | undefined {
  const pick = card.targetSelection
  if (picksApply && pick) {
    if (pick.options) {
      return Object.keys(pick.options).length > 0 ? pick.options : undefined
    }
    if (chat?.provider && pick.agent !== chat.provider) {
      return undefined
    }
  }
  if (!card.options) {
    return undefined
  }
  if (card.optionsAgent !== undefined) {
    return chat?.provider !== undefined && card.optionsAgent !== chat.provider
      ? undefined
      : card.options
  }
  return chat?.providerSwitchedAtFence !== undefined ? undefined : card.options
}

export function isAgentSessionProviderHandoff(
  handoff: unknown
): handoff is AgentSessionProviderHandoff {
  if (!isProviderSwitchObject(handoff)) {
    return false
  }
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
      isAgentSessionProviderContextBoundary(handoff.previousContextBoundary)) &&
    (handoff.previousAccountHome === undefined ||
      isAgentSessionAccountHome(handoff.previousAccountHome)) &&
    (handoff.switchBoundaryOperationId === undefined ||
      (typeof handoff.switchBoundaryOperationId === 'string' &&
        handoff.switchBoundaryOperationId.length > 0 &&
        handoff.switchBoundaryOperationId.length <= MAX_DIVIDER_ID_LENGTH))
  )
}

export function isAgentSessionProviderSwitchDivider(
  divider: unknown
): divider is AgentSessionProviderSwitchDivider {
  if (!isProviderSwitchObject(divider)) {
    return false
  }
  return (
    typeof divider.id === 'string' &&
    divider.id.length > 0 &&
    divider.id.length <= MAX_DIVIDER_ID_LENGTH &&
    isStructuredAgentId(divider.fromAgent) &&
    isStructuredAgentId(divider.toAgent) &&
    (divider.toModel === undefined ||
      (typeof divider.toModel === 'string' &&
        divider.toModel.length > 0 &&
        divider.toModel.length <= MAX_OPTION_KEY_OR_VALUE)) &&
    typeof divider.epoch === 'string' &&
    divider.epoch.length > 0 &&
    divider.epoch.length <= MAX_DIVIDER_ID_LENGTH &&
    typeof divider.anchorSequence === 'number' &&
    Number.isSafeInteger(divider.anchorSequence) &&
    divider.anchorSequence >= 0 &&
    typeof divider.observedAt === 'number' &&
    Number.isSafeInteger(divider.observedAt)
  )
}

export function hasValidOptionalProviderSwitchFields(record: {
  providerHandoff?: unknown
  providerSwitchedAtFence?: unknown
  providerSwitchDividers?: unknown
}): boolean {
  return (
    (record.providerHandoff === undefined ||
      isAgentSessionProviderHandoff(record.providerHandoff)) &&
    (record.providerSwitchedAtFence === undefined ||
      (typeof record.providerSwitchedAtFence === 'number' &&
        Number.isSafeInteger(record.providerSwitchedAtFence) &&
        record.providerSwitchedAtFence > 0)) &&
    (record.providerSwitchDividers === undefined ||
      (Array.isArray(record.providerSwitchDividers) &&
        record.providerSwitchDividers.length <= MAX_PROVIDER_SWITCH_DIVIDERS &&
        record.providerSwitchDividers.every(isAgentSessionProviderSwitchDivider)))
  )
}

export function isAgentSessionHarnessSwitchRow(row: unknown): row is AgentSessionHarnessSwitchRow {
  if (!isProviderSwitchObject(row)) {
    return false
  }
  return (
    isStructuredAgentId(row.fromAgent) &&
    isStructuredAgentId(row.toAgent) &&
    (row.toModel === undefined ||
      (typeof row.toModel === 'string' &&
        row.toModel.length > 0 &&
        row.toModel.length <= MAX_OPTION_KEY_OR_VALUE))
  )
}
