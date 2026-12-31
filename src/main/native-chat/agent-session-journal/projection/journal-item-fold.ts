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

export function journalCompletedToolTurn(item: AgentJournalRenderItem): string | undefined {
  const { body, turnScope, completedToolTurnItemId } = item
  if (completedToolTurnItemId) {
    return completedToolTurnItemId
  }
  const turn = turnScope?.kind === 'turn' ? turnScope.turnItemId : undefined
  if (body.kind === 'tool-call' && body.state !== 'running') {
    return body.codexHelperTurnId ?? turn
  }
  return body.kind === 'diff' ? turn : undefined
}

/** Revisions preserve the current placement, including a handover or rejection's later move. */
export function journalItemRevisionValue(
  existing: AgentJournalRenderItem,
  next: AgentJournalRenderItem
): AgentJournalRenderItem {
  const submitted =
    existing.body.kind === 'message' &&
    existing.body.role === 'user' &&
    parseAgentJournalItemKey(existing.itemId)?.provider === 'orca'
  const { sequenceIndex: _revisedAt, ...revised } = next
  const item = {
    ...revised,
    ...(namesAgentJournalProducer(next) ? {} : agentJournalLinkageFields(existing)),
    body: submitted ? existing.body : next.body,
    sequence: existing.sequence,
    ...(existing.sequenceIndex !== undefined ? { sequenceIndex: existing.sequenceIndex } : {}),
    observedAt: existing.observedAt,
    turnScope: existing.turnScope ?? next.turnScope
  }
  if (next.body.kind === 'tool-call' || next.body.kind === 'diff') {
    // Only store a turn when placement or a replayed running revision would hide the last completion.
    const completed =
      journalCompletedToolTurn(next) ??
      (item.attempt === existing.attempt ? journalCompletedToolTurn(existing) : undefined)
    if (completed && completed !== journalCompletedToolTurn(item)) {
      item.completedToolTurnItemId = completed
    }
  }
  return item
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
