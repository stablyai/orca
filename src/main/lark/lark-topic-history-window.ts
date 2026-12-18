// History window selection for Feishu/Lark group topics with pending merge_forward slot reservation.
import { MERGE_FORWARD_MSG_TYPE } from './lark-merge-forward-format'
import type { LarkListedMessage } from './lark-rest-client'

export type LarkTopicHistoryEntry = { msg: LarkListedMessage; text: string }

const parseMs = (v?: string): number | undefined =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined

function selectWindowWithPendingForwards(
  entries: readonly LarkTopicHistoryEntry[],
  limit: number,
  pendingIds: ReadonlySet<string> | undefined,
  maxReserved: number
): LarkTopicHistoryEntry[] {
  if (entries.length <= limit || !pendingIds || pendingIds.size === 0 || maxReserved <= 0) {
    return entries.slice(-limit)
  }
  const reserved = entries
    .filter(
      (entry) => entry.msg.msgType === MERGE_FORWARD_MSG_TYPE && pendingIds.has(entry.msg.messageId)
    )
    .slice(0, Math.min(maxReserved, limit))
  if (reserved.length === 0) {
    return entries.slice(-limit)
  }
  const reservedSet = new Set(reserved)
  const remainingSlots = Math.max(0, limit - reserved.length)
  const recent =
    remainingSlots > 0
      ? entries.filter((entry) => !reservedSet.has(entry)).slice(-remainingSlots)
      : []
  const keep = new Set([...reserved, ...recent])
  return entries.filter((entry) => keep.has(entry))
}

export function selectTopicHistoryWindow(params: {
  chrono: readonly LarkListedMessage[]
  beforeCur: readonly LarkListedMessage[]
  fetchedRoot?: LarkListedMessage
  rootId?: string
  hasMore: boolean
  wmMs?: number
  maxMessages: number
  maxMergeForwards: number
  pendingForwards?: ReadonlySet<string>
  prepare: (msg: LarkListedMessage) => LarkTopicHistoryEntry | null
}): {
  selected: LarkTopicHistoryEntry[]
  eligibleForwards: ReadonlySet<string>
  leadMore: boolean
  rootMore: boolean
} {
  const {
    chrono,
    beforeCur,
    fetchedRoot,
    rootId,
    hasMore,
    wmMs,
    maxMessages,
    maxMergeForwards,
    pendingForwards,
    prepare
  } = params
  const toEntries = (list: readonly LarkListedMessage[]) => list.flatMap((m) => prepare(m) ?? [])

  if (wmMs !== undefined) {
    const eligible = toEntries(beforeCur.filter((m) => (parseMs(m.createTime) ?? -Infinity) > wmMs))
    const eligibleForwards = new Set(
      eligible
        .filter((entry) => entry.msg.msgType === MERGE_FORWARD_MSG_TYPE)
        .map((entry) => entry.msg.messageId)
    )
    const selected = selectWindowWithPendingForwards(
      eligible,
      maxMessages,
      pendingForwards,
      maxMergeForwards
    )
    const leadMore =
      eligible.length > maxMessages ||
      (hasMore && (parseMs(chrono[0]?.createTime) ?? Infinity) > wmMs)
    return { selected, eligibleForwards, leadMore, rootMore: false }
  }

  const eligible = toEntries(beforeCur)
  const rootMsg =
    fetchedRoot ??
    (rootId ? beforeCur.find((m) => m.messageId === rootId) : undefined) ??
    beforeCur[0]
  const rootEntry = rootMsg ? prepare(rootMsg) : null
  const eligibleForwards = new Set(
    [...eligible, ...(rootEntry ? [rootEntry] : [])]
      .filter((entry) => entry.msg.msgType === MERGE_FORWARD_MSG_TYPE)
      .map((entry) => entry.msg.messageId)
  )
  if (!hasMore && eligible.length <= maxMessages) {
    return { selected: eligible, eligibleForwards, leadMore: false, rootMore: false }
  }
  if (rootEntry) {
    const rest = eligible.filter((e) => e.msg.messageId !== rootEntry.msg.messageId)
    const rootReserved =
      rootEntry.msg.msgType === MERGE_FORWARD_MSG_TYPE &&
      Boolean(pendingForwards?.has(rootEntry.msg.messageId))
    const tail = selectWindowWithPendingForwards(
      rest,
      maxMessages - 1,
      pendingForwards,
      maxMergeForwards - (rootReserved ? 1 : 0)
    )
    return {
      selected: [rootEntry, ...tail],
      eligibleForwards,
      leadMore: false,
      rootMore: hasMore || rest.length > tail.length
    }
  }
  const selected = selectWindowWithPendingForwards(
    eligible,
    maxMessages,
    pendingForwards,
    maxMergeForwards
  )
  return {
    selected,
    eligibleForwards,
    leadMore: hasMore || eligible.length > selected.length,
    rootMore: false
  }
}
