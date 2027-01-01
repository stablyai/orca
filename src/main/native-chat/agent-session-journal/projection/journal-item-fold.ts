import type { AgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  agentJournalLinkageFields,
  isRootAgentJournalItem,
  namesAgentJournalProducer
} from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalReducerState } from './journal-reducer'
import { getJournalInputOrder } from '../input-order/journal-input-order-registry'

export function statedOrDerivedTurnScope(
  state: JournalReducerState,
  write: { body: AgentJournalItemBody; turnScope?: AgentJournalTurnScope }
): AgentJournalTurnScope {
  return write.turnScope ?? state.derivedTurnScope.scopeFor(write.body)
}

export function upsertJournalItem(
  state: JournalReducerState,
  itemId: string,
  revision: number,
  next: AgentJournalRenderItem,
  /** Creation fixes ownerFence and launchAccount; revisions retain them, while executionOwner may change. */
  fences: {
    fence: number
    ownerFence?: number
    executionOwner?: number
    launchAccount?: AgentSessionLaunchedAccount
  }
): void {
  const tombstoned = state.tombstones.get(itemId)
  if (tombstoned !== undefined && revision <= tombstoned) {
    return
  }
  const existing = state.items.get(itemId)
  if (existing && revision <= existing.revision) {
    return
  }
  state.derivedTurnScope.observe(itemId, isRootAgentJournalItem(next), existing?.body, next.body)
  if (fences.executionOwner !== undefined) {
    state.itemExecutionOwners.set(itemId, fences.executionOwner)
  }
  if (!existing) {
    state.items.set(itemId, next)
    state.itemFences.set(itemId, fences.ownerFence ?? fences.fence)
    if (fences.launchAccount) {
      state.itemLaunchAccounts.set(itemId, fences.launchAccount)
    }
    state.tombstones.delete(itemId)
  } else {
    state.items.set(itemId, journalItemRevisionValue(existing, next))
    state.tombstones.delete(itemId)
  }
  getJournalInputOrder(state)?.noteItem(state, itemId)
}

/** A revision that ends a running call carries the host's time for that end; observedAt stays its start. */
function toolCallRevisionBody(
  existing: AgentJournalItemBody,
  next: AgentJournalItemBody,
  endedAt: number | null
): AgentJournalItemBody | null {
  if (existing.kind !== 'tool-call' || next.kind !== 'tool-call' || next.state === 'running') {
    return null
  }
  if (existing.state === 'running') {
    return next.completedAt === undefined && endedAt !== null
      ? { ...next, completedAt: endedAt }
      : null
  }
  // A later revision of an ended call keeps the end it was first seen with.
  if (existing.completedAt !== undefined && next.completedAt === undefined) {
    return { ...next, completedAt: existing.completedAt }
  }
  return null
}

/** Revisions preserve the current placement, including a handover or rejection's later move. */
export function journalItemRevisionValue(
  existing: AgentJournalRenderItem,
  next: AgentJournalRenderItem,
  /** Host time of a live or history catch-up write; null (replay, fork, context replacement, recovery) stamps nothing. */
  endedAt: number | null = null
): AgentJournalRenderItem {
  const submitted =
    existing.body.kind === 'message' &&
    existing.body.role === 'user' &&
    parseAgentJournalItemKey(existing.itemId)?.provider === 'orca'
  const completed = toolCallRevisionBody(existing.body, next.body, endedAt)
  const { sequenceIndex: _revisedAt, ...revised } = next
  return {
    ...revised,
    ...(namesAgentJournalProducer(next) ? {} : agentJournalLinkageFields(existing)),
    body: submitted ? existing.body : (completed ?? next.body),
    sequence: existing.sequence,
    ...(existing.sequenceIndex !== undefined ? { sequenceIndex: existing.sequenceIndex } : {}),
    observedAt: existing.observedAt,
    turnScope: existing.turnScope ?? next.turnScope
  }
}

export function removeJournalItem(
  state: JournalReducerState,
  itemId: string,
  revision: number
): void {
  const existing = state.items.get(itemId)
  if (existing && revision <= existing.revision) {
    return
  }
  const tombstoned = state.tombstones.get(itemId)
  if (tombstoned !== undefined && revision <= tombstoned) {
    return
  }
  if (existing) {
    state.derivedTurnScope.observe(
      itemId,
      isRootAgentJournalItem(existing),
      existing.body,
      undefined
    )
    const turnId = readAgentJournalTurn(existing.body)?.turnId
    if (turnId !== undefined) {
      state.removedTurnIds.add(turnId)
    }
  }
  state.tombstones.set(itemId, revision)
  state.items.delete(itemId)
  state.itemFences.delete(itemId)
  state.itemExecutionOwners.delete(itemId)
  state.itemLaunchAccounts.delete(itemId)
  getJournalInputOrder(state)?.noteItem(state, itemId)
}
