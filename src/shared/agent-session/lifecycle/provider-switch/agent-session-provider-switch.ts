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
import { formatAgentTypeLabel } from '../../../agent-status/presentation/agent-type-label'
import { getAgentSessionOptionLaunchCatalog } from '../../options/agent-session-option-catalog'
import { withChatModel } from '../../options/protocol/agent-session-execution-options'
import { unlistedModelLabel } from '../../options/model-catalog/model-id-label'
import { listedModelDescribing } from '../../options/model-catalog/structured-agent-session-listed-model'
import type { StructuredAgentSessionTargetSelection } from '../../requests/structured-agent-session-send-mutation'
import { isRecord } from '../../../validation/record'
import { isNonNegativeSafeInteger } from '../../../validation/non-negative-safe-integer'

export const AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION = 'harness-switched' as const
export const AGENT_SESSION_MODEL_SWITCHED_PRESENTATION = 'model-switched' as const

const MAX_OPTION_KEY_OR_VALUE = 512
const MAX_OPTIONS_COUNT = 32
const MAX_DIVIDER_ID_LENGTH = 256

export type AgentSessionChangeSurface = 'composer' | 'settings' | 'cli'
export type AgentSessionChangeActor =
  | { kind: 'bot'; botId: string; sessionId?: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'device'; deviceId: string }
export type AgentSessionChangeOrigin = {
  at: number
  via?: AgentSessionChangeSurface
  by?: AgentSessionChangeActor
}
type SwitchModels = {
  fromModel?: string
  toModel?: string
  fromModelLabel?: string
  toModelLabel?: string
}
export type AgentSessionPendingModelChange = SwitchModels & { changedBy: AgentSessionChangeOrigin }
export type StructuredAgentSessionStagedTargetSelection = StructuredAgentSessionTargetSelection & {
  modelLabel?: string
  changedBy?: AgentSessionChangeOrigin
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

export type AgentSessionHarnessSwitchRow = SwitchModels & {
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  changedBy?: AgentSessionChangeOrigin
}

export type AgentSessionProviderSwitchFields = {
  pendingAccountMove?: { accountId: string | null; launchFence: number }
  /** Pending conversation context handoff after switching harnesses with prior history. */
  providerHandoff?: AgentSessionProviderHandoff
  /** Runtime fence stamped at the most recent provider switch commit; rejects stale pre-switch options. */
  providerSwitchedAtFence?: number
  /** The divider that switch owes the transcript; the journal row is derived from it. */
  providerSwitchDivider?: AgentSessionHarnessSwitchRow
  /** Passive next-turn agent pick staged on the record; inherited by non-composer wakes. */
  stagedTargetSelection?: StructuredAgentSessionStagedTargetSelection
  /** The confirmed Home agent and the saved bot setup it can override. */
  confirmedHomeKey?: string
  defaultSwitchDismissedAt?: number
  /** A person's latest model choice. Unlike the pending change, it outlives the divider. */
  lastModelPick?: AgentSessionPendingModelChange
  /** A person picked the chat's current effort; unset for one its agent reported or a move saved. */
  effortPicked?: true
  pendingModelChange?: AgentSessionPendingModelChange
}

/** Each committed switch owns one divider row, named by its fence, so repair is idempotent. */
export function providerSwitchDividerItemId(switchedAtFence: number): string {
  return `harness-switch:fence-${switchedAtFence}`
}

export const modelSwitchDividerItemId = (fence: number, p: AgentSessionPendingModelChange) =>
  `model-switch:${fence}:${p.changedBy.at}:${encodeURIComponent(p.fromModel ?? '')}:${encodeURIComponent(p.toModel ?? '')}`

export function harnessSwitchModelLabel(agent: string, modelId?: string, label?: string): string {
  const seed = !label && modelId ? getAgentSessionOptionLaunchCatalog(agent)?.models : null
  const found = seed && modelId ? listedModelDescribing(seed, undefined, modelId)?.label : undefined
  return (
    label ||
    (!modelId ? formatAgentTypeLabel(agent, agent) : found || unlistedModelLabel(agent, modelId))
  )
}

export const isCrossProviderHarnessSwitchStatus = (b: {
  kind: string
  presentation?: string
  harnessSwitch?: { fromAgent: string; toAgent: string }
}) =>
  b.kind === 'status' &&
  b.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION &&
  (!b.harnessSwitch || b.harnessSwitch.fromAgent !== b.harnessSwitch.toAgent)

export const isExternalStagedTarget = (s?: { changedBy?: AgentSessionChangeOrigin }): boolean =>
  s?.changedBy?.via === 'settings' || s?.changedBy?.via === 'cli'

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
 *  chat's current agent (legacy untagged cards drop stale options once the chat has switched).
 *  Nobody chose options for a connector's message: on the chat's agent it runs on the chat's own.
 *  A card nobody chose a model for keeps its other options and runs on the chat's current model. */
export function queuedCardTurnOptions<T extends Readonly<Record<string, string>>>(
  card: {
    readonly body?: { readonly origin?: string }
    readonly options?: T | null
    readonly optionsAgent?: string
    readonly followsChatModel?: true
    readonly targetSelection?: { readonly agent: string; readonly options?: T }
  },
  picksApply: boolean | undefined = isAgentSessionProviderSwitchReleased(),
  chat?: {
    readonly provider?: string
    readonly providerSwitchedAtFence?: number
    readonly options?: Readonly<Record<string, string>>
  }
): T | Record<string, string> | undefined {
  const pick = card.targetSelection
  const switches = picksApply && pick && chat?.provider && pick.agent !== chat.provider
  if (card.body?.origin === 'connector' && !switches) {
    // Unpicked Fast is off for Claude, as a message sent now would say.
    return { ...(chat?.provider === 'claude' ? { fastMode: 'false' } : {}), ...chat?.options }
  }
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
  const stale =
    card.optionsAgent !== undefined
      ? chat?.provider !== undefined && card.optionsAgent !== chat.provider
      : chat?.providerSwitchedAtFence !== undefined
  if (stale) {
    return undefined
  }
  return card.followsChatModel ? withChatModel(card.options, chat?.options) : card.options
}

export function isAgentSessionProviderHandoff(
  handoff: unknown
): handoff is AgentSessionProviderHandoff {
  if (!isRecord(handoff)) {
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

const isStr = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max
const isOptModel = (v: unknown): v is string | undefined =>
  v === undefined || isStr(v, MAX_OPTION_KEY_OR_VALUE)
export function isAgentSessionChangeOrigin(v: unknown): v is AgentSessionChangeOrigin {
  const okId = (id: unknown) => isStr(id, MAX_DIVIDER_ID_LENGTH)
  const vias: readonly unknown[] = [undefined, 'composer', 'settings', 'cli']
  if (!isRecord(v) || !isNonNegativeSafeInteger(v.at) || !vias.includes(v.via)) {
    return false
  }
  const by = v.by
  if (by === undefined) {
    return true
  }
  return (
    isRecord(by) &&
    ((by.kind === 'bot' && okId(by.botId) && (by.sessionId === undefined || okId(by.sessionId))) ||
      (by.kind === 'session' && okId(by.sessionId)) ||
      (by.kind === 'device' && okId(by.deviceId)))
  )
}

export const isAgentSessionPendingModelChange = (v: unknown): v is AgentSessionPendingModelChange =>
  isRecord(v) &&
  [v.fromModel, v.toModel, v.fromModelLabel, v.toModelLabel].every(isOptModel) &&
  isAgentSessionChangeOrigin(v.changedBy)

export const agentSessionChangeOriginsEqual = (
  a?: AgentSessionChangeOrigin,
  b?: AgentSessionChangeOrigin,
  compareAt = true
): boolean => {
  const k = (x?: AgentSessionChangeActor) =>
    !x
      ? ''
      : x.kind === 'bot'
        ? `b:${x.botId}\0${x.sessionId ?? ''}`
        : `${x.kind}:${x.kind === 'session' ? x.sessionId : x.deviceId}`
  return (
    a === b ||
    Boolean(a && b && (!compareAt || a.at === b.at) && a.via === b.via && k(a.by) === k(b.by))
  )
}

export function isStructuredAgentSessionTargetSelection(
  value: unknown
): value is StructuredAgentSessionStagedTargetSelection {
  if (!isRecord(value)) {
    return false
  }
  return (
    isStructuredAgentId(value.agent) &&
    (value.options === undefined || isAgentSessionOptions(value.options)) &&
    (value.permissionMode === undefined ||
      (typeof value.permissionMode === 'string' &&
        value.permissionMode.length > 0 &&
        value.permissionMode.length <= MAX_OPTION_KEY_OR_VALUE)) &&
    isOptModel(value.modelLabel) &&
    (value.changedBy === undefined || isAgentSessionChangeOrigin(value.changedBy))
  )
}

export function structuredTargetSelectionsEqual(
  a: StructuredAgentSessionTargetSelection | undefined,
  b: StructuredAgentSessionTargetSelection | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.agent !== b.agent || a.permissionMode !== b.permissionMode) {
    return false
  }
  const aEntries = a.options ? Object.entries(a.options) : []
  const bEntries = b.options ? Object.entries(b.options) : []
  return (
    aEntries.length === bEntries.length &&
    aEntries.every(([key, value]) => b.options?.[key] === value)
  )
}

export const stagedTargetSelectionsEqual = (
  a?: StructuredAgentSessionStagedTargetSelection,
  b?: StructuredAgentSessionStagedTargetSelection
): boolean =>
  structuredTargetSelectionsEqual(a, b) &&
  a?.modelLabel === b?.modelLabel &&
  agentSessionChangeOriginsEqual(a?.changedBy, b?.changedBy)

export function hasValidOptionalProviderSwitchFields(record: {
  providerHandoff?: unknown
  providerSwitchedAtFence?: unknown
  providerSwitchDivider?: unknown
  stagedTargetSelection?: unknown
  confirmedHomeKey?: unknown
  defaultSwitchDismissedAt?: unknown
  lastModelPick?: unknown
  effortPicked?: unknown
  pendingModelChange?: unknown
}): boolean {
  return (
    (record.providerSwitchDivider === undefined ||
      isAgentSessionHarnessSwitchRow(record.providerSwitchDivider)) &&
    (record.providerHandoff === undefined ||
      isAgentSessionProviderHandoff(record.providerHandoff)) &&
    (record.providerSwitchedAtFence === undefined ||
      (typeof record.providerSwitchedAtFence === 'number' &&
        Number.isSafeInteger(record.providerSwitchedAtFence) &&
        record.providerSwitchedAtFence > 0)) &&
    (record.stagedTargetSelection === undefined ||
      isStructuredAgentSessionTargetSelection(record.stagedTargetSelection)) &&
    (record.confirmedHomeKey === undefined || typeof record.confirmedHomeKey === 'string') &&
    (record.defaultSwitchDismissedAt === undefined ||
      isNonNegativeSafeInteger(record.defaultSwitchDismissedAt)) &&
    (record.lastModelPick === undefined ||
      isAgentSessionPendingModelChange(record.lastModelPick)) &&
    (record.effortPicked === undefined || record.effortPicked === true) &&
    (record.pendingModelChange === undefined ||
      isAgentSessionPendingModelChange(record.pendingModelChange))
  )
}

export function isAgentSessionHarnessSwitchRow(row: unknown): row is AgentSessionHarnessSwitchRow {
  if (!isRecord(row)) {
    return false
  }
  return (
    isStructuredAgentId(row.fromAgent) &&
    isStructuredAgentId(row.toAgent) &&
    [row.fromModel, row.toModel, row.fromModelLabel, row.toModelLabel].every(isOptModel) &&
    (row.changedBy === undefined || isAgentSessionChangeOrigin(row.changedBy))
  )
}
