// The message ids of a cut's automatic continues, readable where the journal reads its cuts.
import { createHash } from 'node:crypto'
import type { NativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

export const usageLimitContinueIdentity = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
): string => JSON.stringify([cut.turnItemId, cut.resetsAt])

/** Names the cut an automatic continue answers; its message id carries this, so the journal keeps the chain. */
export const usageLimitContinueTag = (
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
) => createHash('sha256').update(usageLimitContinueIdentity(cut)).digest('hex').slice(0, 16)

/** `<13-digit time>-<tag><16 random hex>`, as the sweep writes it. */
export function usageLimitContinueMessageId(at: number, tag: string, random: string): string {
  return `${Math.trunc(at).toString().padStart(13, '0')}-${tag}${random}`
}

/** Whether `clientMessageId` is an automatic continue (or fallback move) that answers `cut`. */
export function answersUsageLimitCut(
  clientMessageId: string,
  cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'>
): boolean {
  return new RegExp(`^\\d{13}-${usageLimitContinueTag(cut)}[0-9a-f]{16}$`).test(clientMessageId)
}
