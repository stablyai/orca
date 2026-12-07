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

/** A harness switch requested while the current harness still owes work. Applied as soon as the
 *  running turn settles, before the next or queued turn starts. */
export type AgentSessionPendingProviderSwitch = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  fromProvider: StructuredAgentId
  requestedAt: number
  /** The claimed queued send this switch belongs to; dropped once that send is no longer owed. */
  forSubmission?: string
}

export type AgentSessionJournalPosition = {
  epoch: string
  sequence: number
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
  /** Account home associated with `previousHandleChain`; prevents restoring onto a different account. */
  previousAccountHome?: AgentSessionAccountHome
  /** Operation ID of the `providerContextBoundary` minted by this switch; mismatch proves a newer `/clear`. */
  switchBoundaryOperationId?: string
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
  /** Journal cursor at the most recent provider switch commit; cards queued earlier drop stale options. */
  providerSwitchedAt?: AgentSessionJournalPosition
  /** Runtime fence stamped at the most recent provider switch commit; rejects stale pre-switch options. */
  providerSwitchedAtFence?: number
}

export type AgentSessionSwitchProviderResult = {
  agent: StructuredAgentId
  applied: 'immediate' | 'pending' | 'unchanged'
  options: Record<string, string>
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

export function isAgentSessionPendingProviderSwitch(
  pending: unknown
): pending is AgentSessionPendingProviderSwitch {
  if (!isProviderSwitchObject(pending)) {
    return false
  }
  return (
    isStructuredAgentId(pending.provider) &&
    isAgentSessionAccountHome(pending.accountHome) &&
    isStructuredAgentId(pending.fromProvider) &&
    Number.isSafeInteger(pending.requestedAt) &&
    (pending.options === undefined || isAgentSessionOptions(pending.options)) &&
    (pending.permissionMode === undefined ||
      (typeof pending.permissionMode === 'string' &&
        pending.permissionMode.length > 0 &&
        pending.permissionMode.length <= MAX_OPTION_KEY_OR_VALUE)) &&
    (pending.forSubmission === undefined ||
      (typeof pending.forSubmission === 'string' &&
        pending.forSubmission.length > 0 &&
        pending.forSubmission.length <= MAX_OPTION_KEY_OR_VALUE))
  )
}

export function isAgentSessionJournalPosition(
  position: unknown
): position is AgentSessionJournalPosition {
  if (!isProviderSwitchObject(position)) {
    return false
  }
  return (
    typeof position.epoch === 'string' &&
    position.epoch.length > 0 &&
    position.epoch.length <= MAX_DIVIDER_ID_LENGTH &&
    typeof position.sequence === 'number' &&
    Number.isSafeInteger(position.sequence) &&
    position.sequence >= 0
  )
}

/** The options a queued card's turn runs with. While picks apply, a pick's own options decide (an
 *  empty set: none). Otherwise the card's own, unless a later switch superseded them, as before picks:
 *  a card keeps the options it was composed with, so turning switching off runs it unchanged. A caller
 *  that never switches names the chat's agent, so a pick of another agent keeps the composed options. */
export function queuedCardTurnOptions<T extends Readonly<Record<string, string>>>(
  card: {
    readonly options?: T | null
    readonly queuedAt?: AgentSessionJournalPosition | null
    readonly targetSelection?: { readonly agent: string; readonly options?: T }
  },
  picksApply: boolean | undefined = isAgentSessionProviderSwitchReleased(),
  chat?: { readonly providerSwitchedAt?: AgentSessionJournalPosition; readonly provider?: string }
): T | undefined {
  const pick = card.targetSelection
  const picked =
    picksApply && (!chat?.provider || pick?.agent === chat.provider) ? pick?.options : undefined
  if (picked) {
    return Object.keys(picked).length > 0 ? picked : undefined
  }
  return card.options &&
    !queuedCardOptionsSupersededByProviderSwitch(card.queuedAt, chat?.providerSwitchedAt)
    ? card.options
    : undefined
}

/** True when a queued card was created before the most recent committed harness switch. */
export function queuedCardOptionsSupersededByProviderSwitch(
  queuedAt: AgentSessionJournalPosition | null | undefined,
  providerSwitchedAt: AgentSessionJournalPosition | undefined
): boolean {
  if (!providerSwitchedAt) {
    return false
  }
  if (!queuedAt) {
    return true
  }
  return (
    queuedAt.epoch !== providerSwitchedAt.epoch || queuedAt.sequence < providerSwitchedAt.sequence
  )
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
  providerSwitchedAt?: unknown
  providerSwitchedAtFence?: unknown
}): boolean {
  return (
    (record.pendingProviderSwitch === undefined ||
      isAgentSessionPendingProviderSwitch(record.pendingProviderSwitch)) &&
    (record.providerHandoff === undefined ||
      isAgentSessionProviderHandoff(record.providerHandoff)) &&
    (record.providerSwitchedAt === undefined ||
      isAgentSessionJournalPosition(record.providerSwitchedAt)) &&
    (record.providerSwitchedAtFence === undefined ||
      (typeof record.providerSwitchedAtFence === 'number' &&
        Number.isSafeInteger(record.providerSwitchedAtFence) &&
        record.providerSwitchedAtFence > 0))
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
