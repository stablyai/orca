// The Bots section's Orca Cloud rows, pure: one per cloud bot the caller can see, with what it
// needs from them and whether one of its runs is at work. Order is by name, stable across reads.
import type { BotSummary } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import type { RunSummary } from '../../../../shared/cloud-bots/cloud-bots-run-wire'

export type CloudBotSidebarStatus = 'enabled' | 'draft' | 'paused' | 'off'

export type CloudBotSidebarRow = {
  botId: string
  name: string
  avatarRef: string | null
  status: CloudBotSidebarStatus
  pauseReason: string | null
  /** Items in the caller's Needs you for this bot. */
  needsYou: number
  /** One of its runs is underway (not waiting on a person, not ended). */
  working: boolean
}

// Phases where the bot itself is busy; waits on a person or on GitHub read as quiet.
const WORKING_PHASES = new Set(['queued', 'provisioning', 'working', 'publishing'])

function statusOf(state: string): CloudBotSidebarStatus {
  if (state === 'enabled' || state === 'draft' || state === 'paused') {
    return state
  }
  return 'off'
}

export function cloudBotSidebarRows(
  bots: readonly BotSummary[],
  needsYou: readonly NeedsYouItem[],
  runs: readonly Pick<RunSummary, 'botId' | 'phase'>[]
): CloudBotSidebarRow[] {
  const needs = new Map<string, number>()
  for (const item of needsYou) {
    needs.set(item.botId, (needs.get(item.botId) ?? 0) + 1)
  }
  const working = new Set(
    runs.filter((run) => WORKING_PHASES.has(run.phase)).map((run) => run.botId)
  )
  return bots
    .filter((bot) => bot.state !== 'deleted')
    .map((bot) => ({
      botId: bot.botId,
      name: bot.name,
      avatarRef: bot.avatarRef ?? null,
      status: statusOf(bot.state),
      pauseReason: bot.pauseReason ?? null,
      needsYou: needs.get(bot.botId) ?? 0,
      working: working.has(bot.botId)
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.botId.localeCompare(b.botId))
}
