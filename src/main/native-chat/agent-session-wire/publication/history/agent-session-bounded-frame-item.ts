import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { boundJournalKeyComponent } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  measureHistoryItem,
  type HistoryItemForm,
  oversizedHistoryItem
} from './agent-session-history-page-bounds'
import { shortenedAgentJournalItem } from './agent-session-item-wire-form'
import { jsonBytes } from './json-string-shortening'

/** Reserve room for several rows per page. */
export const BOUNDED_FRAME_ROW_BYTES = BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 8

/** Bound marker identifiers so the fallback itself fits; omit provenance readers can do without. */
function oversizedFrameItem(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const {
    providerParentRef: _provenance,
    agentId,
    parentAgentId,
    turnScope,
    ...marker
  } = oversizedHistoryItem(item)
  return {
    ...marker,
    ...(agentId === undefined ? {} : { agentId: boundJournalKeyComponent(agentId) }),
    ...(parentAgentId === undefined
      ? {}
      : { parentAgentId: boundJournalKeyComponent(parentAgentId) }),
    ...(turnScope?.kind === 'turn'
      ? { turnScope: { kind: 'turn', turnItemId: boundJournalKeyComponent(turnScope.turnItemId) } }
      : turnScope === undefined
        ? {}
        : { turnScope })
  }
}

// Revision objects are immutable, so readers/subscribers may reuse the bounded form.
const bounded = new WeakMap<AgentJournalRenderItem, HistoryItemForm>()

export function optionalRowOwnerBytes(item: AgentJournalRenderItem): number {
  if (item.body.kind === 'bot-item-note' && item.body.owner !== undefined) {
    return jsonBytes({ owner: item.body.owner }) - 1
  }
  if (item.body.kind === 'message') {
    let bytes = 0
    if (item.body.itemOwner !== undefined) {
      bytes += jsonBytes({ itemOwner: item.body.itemOwner }) - 1
    }
    const from = item.body.from
    if (
      from?.orchestration?.message === 'mail-notice' &&
      from.orchestration.itemOwner !== undefined
    ) {
      bytes += jsonBytes({ itemOwner: from.orchestration.itemOwner }) - 1
    }
    return bytes
  }
  return 0
}

export function stripOptionalRowOwner(item: AgentJournalRenderItem): AgentJournalRenderItem {
  if (item.body.kind === 'bot-item-note' && item.body.owner !== undefined) {
    const { owner: _owner, ...rest } = item.body
    return { ...item, body: rest }
  }
  if (item.body.kind === 'message') {
    const from = item.body.from
    const hasNoticeOwner =
      from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined
    if (item.body.itemOwner === undefined && !hasNoticeOwner) {
      return item
    }
    const { itemOwner: _bodyOwner, ...bodyRest } = item.body
    if (!hasNoticeOwner || !from || from.orchestration?.message !== 'mail-notice') {
      return { ...item, body: bodyRest }
    }
    const { itemOwner: _noticeOwner, ...orchRest } = from.orchestration
    return { ...item, body: { ...bodyRest, from: { ...from, orchestration: orchRest } } }
  }
  return item
}

export function boundProjectedRows(
  before: readonly AgentJournalRenderItem[],
  after: readonly AgentJournalRenderItem[]
): { items: readonly AgentJournalRenderItem[]; changed: boolean } {
  let keptOriginal = false
  const boundedItems = after.map((nextItem, index) => {
    const prevItem = before[index]
    if (nextItem === prevItem || prevItem === undefined) {
      return nextItem
    }
    const prevBytes = bounded.get(prevItem)?.bytes
    const nextBytes =
      prevBytes !== undefined ? prevBytes + optionalRowOwnerBytes(nextItem) : jsonBytes(nextItem)
    if (nextBytes > BOUNDED_FRAME_ROW_BYTES) {
      keptOriginal = true
      return prevItem
    }
    return nextItem
  })
  return keptOriginal ? { items: boundedItems, changed: true } : { items: after, changed: false }
}

export function stripOptionalRowOwnersFromItems(items: readonly AgentJournalRenderItem[]): {
  items: AgentJournalRenderItem[]
  savedBytes: number
} {
  let savedBytes = 0
  const stripped = items.map((item) => {
    const ownerBytes = optionalRowOwnerBytes(item)
    if (ownerBytes === 0) {
      return item
    }
    savedBytes += ownerBytes
    return stripOptionalRowOwner(item)
  })
  return { items: stripped, savedBytes }
}

export function boundedFrameItem(formed: HistoryItemForm): HistoryItemForm {
  const { item, bytes } = formed
  let result = bounded.get(item)
  if (result === undefined) {
    // Drop optional display-only owner metadata before shortening transcript text or attachment paths.
    let candidate = item
    let candidateBytes = bytes
    if (bytes > BOUNDED_FRAME_ROW_BYTES) {
      const ownerBytes = optionalRowOwnerBytes(item)
      if (ownerBytes > 0) {
        const stripped = stripOptionalRowOwner(item)
        const strippedBytes = bytes - ownerBytes
        if (strippedBytes <= BOUNDED_FRAME_ROW_BYTES) {
          const measured: HistoryItemForm = { item: stripped, bytes: strippedBytes }
          bounded.set(item, measured)
          bounded.set(measured.item, measured)
          return measured
        }
        candidate = stripped
        candidateBytes = strippedBytes
      }
    }
    const fitted =
      shortenedAgentJournalItem(candidate, BOUNDED_FRAME_ROW_BYTES, candidateBytes) ??
      oversizedFrameItem(candidate)
    result = fitted === item ? formed : measureHistoryItem(fitted)
    bounded.set(item, result)
    bounded.set(result.item, result)
  }
  return result
}
