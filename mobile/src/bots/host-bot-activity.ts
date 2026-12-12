import {
  botPreviewSignal,
  botStatusNeedsAttention,
  type BotPreviewFacts,
  type BotPreviewSignal
} from '../../../src/shared/bots/bot-collapsed-preview'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'

/** Work a capped list never hides: running, or a needs-you dot (asking, failed, unconfirmed). */
export function isLiveStatus(status: WorktreeStatus): boolean {
  return status === 'working' || status === 'monitoring' || botStatusNeedsAttention(status)
}

/** A listed bot's Agent Activity rank: what it shows the owner, Needs you items counted, and nothing
 *  live for a down host. As on the desktop, Hide sleeping hides a quiet bot unless it is open. */
export function hostBotActivity(
  preview: BotPreviewFacts,
  line: { itemsNeedingYou: number },
  offline: string | undefined,
  rows: readonly { row: { isActive?: boolean } }[]
): { signal: BotPreviewSignal; asleep: boolean } {
  const signal = offline
    ? null
    : botPreviewSignal(line.itemsNeedingYou > 0 ? { ...preview, attention: true } : preview)
  return { signal, asleep: signal === null && !rows.some(({ row }) => row.isActive) }
}
