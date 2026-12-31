import * as z from 'zod'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { AnnouncementEntry } from './announcement'

const seenReply = z.object({ seen: z.array(z.string()), pairedAt: z.number().nullable() })
export type SeenAnnouncements = z.infer<typeof seenReply>

// The person's computers keep this, not the phone: a page can't add a key to an app already released, and
// someone with two phones is told once.
const seenAnnouncements = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'mobileAnnouncements.mobile-seen',
    method: 'mobileAnnouncements.seen',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('seen', seenReply)
  })
)

/** Null from a computer that is too old to keep them, or that did not answer. */
export async function readSeenAnnouncements(client: RpcClient): Promise<SeenAnnouncements | null> {
  try {
    return seenAnnouncements.interpret(await seenAnnouncements.request(client, {}))
  } catch {
    return null
  }
}

export async function markAnnouncementsSeen(
  client: RpcClient,
  ids: readonly string[]
): Promise<void> {
  try {
    seenAnnouncements.interpret(await seenAnnouncements.request(client, { add: [...ids] }))
  } catch {
    // It may then be shown once more.
  }
}

/** The newest announcement that none of the person's computers has seen shown; `answers` is what each said. */
export function newestUnseen(
  entries: readonly AnnouncementEntry[],
  answers: readonly SeenAnnouncements[]
): AnnouncementEntry | null {
  const firstPaired = Math.min(...answers.map(({ pairedAt }) => pairedAt ?? 0))
  return answers.length === 0
    ? null
    : (entries.find(
        ({ id, since }) => since > firstPaired && !answers.some(({ seen }) => seen.includes(id))
      ) ?? null)
}
