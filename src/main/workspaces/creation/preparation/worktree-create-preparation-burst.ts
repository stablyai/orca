import { setBoundedMapEntry } from '../../../runtime/repositories/remote-fetch-cache'

const WORKTREE_CREATE_PREPARATION_CONSUME_MAX = 64

const lastConsumedAt = new Map<string, number>()

/** Only creates within `windowMs` of each other justify keeping a full replacement checkout on disk. */
export function recordPreparationConsume(key: string, windowMs: number, now = Date.now()): boolean {
  const previous = lastConsumedAt.get(key)
  setBoundedMapEntry(lastConsumedAt, key, now, WORKTREE_CREATE_PREPARATION_CONSUME_MAX)
  return previous !== undefined && now - previous <= windowMs
}

export function resetPreparationConsumeHistoryForTests(): void {
  lastConsumedAt.clear()
}
