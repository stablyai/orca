import { hasChangedPrompt } from '#shared/notifications/thread-snooze'
import type { SavedThread } from '../thread-record'

export type SnoozeFields = Pick<
  SavedThread,
  | 'snoozedUntil'
  | 'snoozeChangedAt'
  | 'snoozedOver'
  | 'snoozedPromptIds'
  | 'snoozedWorkers'
  | 'snoozedFault'
  | 'snoozeFromHost'
  | 'wokeAt'
>

export function snoozeOf(row?: SnoozeFields): SnoozeFields {
  return {
    snoozedUntil: row?.snoozedUntil,
    snoozeChangedAt: row?.snoozeChangedAt,
    snoozedOver: row?.snoozedOver,
    snoozedPromptIds: row?.snoozedPromptIds,
    snoozedWorkers: row?.snoozedWorkers,
    snoozedFault: row?.snoozedFault,
    snoozeFromHost: row?.snoozeFromHost,
    wokeAt: row?.wokeAt
  }
}

export function choiceRevision(record: SavedThread): number {
  return Math.max(record.completionAt ?? 0, record.snoozeChangedAt ?? 0)
}

export function nextSnoozeRevision(record: SavedThread): number {
  return Math.max(Date.now(), choiceRevision(record) + 1)
}

function currentPrompt(row: SavedThread, prior: SavedThread): boolean {
  if (row.sentAt !== undefined && prior.sentAt !== undefined) {
    if (row.sentAt !== prior.sentAt) {
      return row.sentAt > prior.sentAt
    }
    if (prior.promptId && (!row.promptId || hasChangedPrompt(row, prior))) {
      return false
    }
  }
  if (
    row.promptAt !== undefined &&
    prior.promptAt !== undefined &&
    row.promptAt !== prior.promptAt
  ) {
    return row.promptAt > prior.promptAt
  }
  return row.at > prior.at || (row.at === prior.at && (!row.turn || row.turn >= (prior.turn ?? 0)))
}

// A message can join an existing turn while the same session has two history keys.
export function hasNewMessage(row: SavedThread, prior: SavedThread): boolean {
  const localOnly = prior.promptId && prior.promptAt === undefined
  if (!localOnly && row.sentAt !== undefined) {
    return row.sentAt > (prior.sentAt ?? prior.promptAt ?? prior.at)
  }
  return currentPrompt(row, prior) && hasChangedPrompt(row, prior)
}

export function snoozeAfterMessage(
  prior: SavedThread | undefined,
  incoming: SavedThread
): SnoozeFields {
  if (prior?.snoozedUntil === undefined || !hasNewMessage(incoming, prior)) {
    return snoozeOf(prior)
  }
  const sent = incoming.sentAt
  const at = sent !== undefined && sent > (prior.sentAt ?? prior.at) ? sent : incoming.at
  return snoozeOf({
    wokeAt: Math.min(at, prior.snoozedUntil),
    snoozeChangedAt: choiceRevision(prior) + 1
  })
}

export function messageFields(row: SavedThread, prior?: SavedThread) {
  // Replays can omit the interaction key or carry a prompt older than the saved row.
  const latest =
    prior && (!currentPrompt(row, prior) || (!row.promptId && row.sentAt === undefined))
      ? prior
      : row
  const promptId = latest.promptId
  // Byte-only restatements cannot erase a host clock already learned for this submission.
  const changed = prior && hasChangedPrompt(latest, prior)
  const same = prior && promptId === prior.promptId && !changed
  return {
    sentAt: latest.sentAt ?? (changed ? undefined : prior?.sentAt),
    promptId,
    promptAt: latest.promptAt ?? (same ? prior.promptAt : undefined),
    promptInteractionId:
      latest.promptInteractionId ?? (same ? prior.promptInteractionId : undefined)
  }
}
