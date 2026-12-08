import type { FeishuStore } from './feishu-store-ops'
import type { FeishuTransport } from './feishu-transport'
import { FeishuReactionRequestError } from './feishu-transport'

export const FEISHU_ACK_REACTION = 'OnIt'
const ORPHAN_REACTION_AFTER_MS = 15 * 60_000
export type FeishuAckReactionResult = 'added' | 'definitive-failed' | 'uncertain' | 'skipped'

export async function addFeishuAckReaction(
  api: Pick<FeishuTransport, 'addReaction'>,
  inbox: Pick<FeishuStore, 'startReaction' | 'reactionAdded' | 'reactionFailed'>,
  account: string,
  mid: string,
  signal: AbortSignal,
  active: () => boolean
): Promise<FeishuAckReactionResult> {
  if (!api.addReaction || signal.aborted || !active()) {
    return 'skipped'
  }
  if (!(await inbox.startReaction(account, mid, Date.now())) || signal.aborted || !active()) {
    return 'skipped'
  }
  try {
    const reactionId = await api.addReaction(mid, FEISHU_ACK_REACTION)
    await inbox.reactionAdded(account, mid, reactionId)
    return 'added'
  } catch (error) {
    if (error instanceof FeishuReactionRequestError && error.definitive) {
      await inbox.reactionFailed(account, mid).catch(() => {})
      return 'definitive-failed'
    }
    return 'uncertain'
  }
}

/** Best effort: a failed delete stays pending for the next connection wake. */
export async function removeFeishuAckReaction(
  api: Pick<FeishuTransport, 'removeReaction'>,
  inbox: Pick<FeishuStore, 'reactionState' | 'reactionRemoved' | 'reactionCleanupFailed'>,
  account: string,
  mid: string,
  signal?: AbortSignal
): Promise<boolean> {
  const state = await inbox.reactionState(account, mid)
  if (!state || (state.state !== 'adding' && state.state !== 'added')) {
    return true
  }
  if (!api.removeReaction) {
    await inbox.reactionRemoved(account, mid)
    return true
  }
  try {
    await (signal
      ? api.removeReaction(mid, state.id ?? undefined, signal)
      : api.removeReaction(mid, state.id ?? undefined))
    await inbox.reactionRemoved(account, mid)
    return true
  } catch {
    await inbox.reactionCleanupFailed(account, mid, Date.now())
    return false
  }
}

export async function clearFeishuAckReactions(
  api: Pick<FeishuTransport, 'removeReaction'>,
  inbox: Pick<
    FeishuStore,
    'reactionCandidates' | 'reactionState' | 'reactionRemoved' | 'reactionCleanupFailed'
  >,
  account: string,
  now: number,
  limit = 32,
  includeUnsettled = false,
  signal?: AbortSignal
): Promise<boolean> {
  const cutoff = includeUnsettled ? Number.MAX_SAFE_INTEGER : now - ORPHAN_REACTION_AFTER_MS
  let pending = false
  let after: string | undefined
  while (true) {
    if (signal?.aborted) {
      return true
    }
    const rows = await inbox.reactionCandidates(account, cutoff, limit, after)
    if (rows.length === 0) {
      break
    }
    for (const row of rows) {
      after = row.mid
      if (!(await removeFeishuAckReaction(api, inbox, account, row.mid, signal))) {
        pending = true
      }
    }
  }
  return pending
}
