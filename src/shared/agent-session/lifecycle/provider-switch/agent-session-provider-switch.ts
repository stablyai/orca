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

export type AgentSessionProviderSwitchFields = {
  /** Pending conversation context handoff after switching harnesses with prior history. */
  providerHandoff?: AgentSessionProviderHandoff
  /** Runtime fence stamped at the most recent provider switch commit; rejects stale pre-switch options. */
  providerSwitchedAtFence?: number
  /** The divider that switch owes the transcript; the journal row is derived from it. */
  providerSwitchDivider?: AgentSessionHarnessSwitchRow
}

/** Each committed switch owns one divider row, named by its fence, so repair is idempotent. */
export function providerSwitchDividerItemId(switchedAtFence: number): string {
  return `harness-switch:fence-${switchedAtFence}`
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

export function hasValidOptionalProviderSwitchFields(record: {
  providerHandoff?: unknown
  providerSwitchedAtFence?: unknown
  providerSwitchDivider?: unknown
}): boolean {
  return (
    (record.providerSwitchDivider === undefined ||
      isAgentSessionHarnessSwitchRow(record.providerSwitchDivider)) &&
    (record.providerHandoff === undefined ||
      isAgentSessionProviderHandoff(record.providerHandoff)) &&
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

const OWED_SWITCH_KEPT_OFF = 'owed-switch-kept-off'

/** The one line a chat gets, until it next switches agents, when a switch it owes to `toAgent` can't happen. */
export function owedSwitchNoticeId(switchedAtFence: number | undefined, toAgent: string): string {
  return `${OWED_SWITCH_KEPT_OFF}:${switchedAtFence ?? 0}:${toAgent}`
}

/** Whether that line for `toAgent` was written since the chat's last agent switch divider. */
export function owedSwitchKeptOff(
  items: readonly { itemId: string; body: { kind: string; presentation?: string } }[],
  toAgent: string
): boolean {
  const suffix = encodeURIComponent(`:${toAgent}`)
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const { itemId, body } = items[index]!
    if (
      body.kind === 'status' &&
      body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    ) {
      return false
    }
    if (itemId.includes(OWED_SWITCH_KEPT_OFF) && itemId.endsWith(suffix)) {
      return true
    }
  }
  return false
}
