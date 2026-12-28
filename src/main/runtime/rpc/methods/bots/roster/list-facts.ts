// What bots.list carries beyond each bot's record: active waits, paired server prompts, and visible
// Needs you counts with their snapshot and refresh times.
import { listBotWaits } from '#shared/bots/automations/bot-list-waits'
import { BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { listPairedServerPromptBotIds } from '../../../../orchestration/db/federation/paired-server-asks-store'
import type { RpcContext } from '../../../core'
import type { BotNeedsYouCountOptions } from '../../../../../bots/items/bot-items-ops'
import type { Bot } from '#shared/bot-types'
import { itemsSeenForViewer } from '../items/owner-person'

export function needsLegacyBotCounts({
  pairedDeviceId,
  clientCapabilities
}: Pick<RpcContext, 'pairedDeviceId' | 'clientCapabilities'>): boolean {
  return (
    pairedDeviceId !== undefined &&
    !clientCapabilities?.includes(BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY)
  )
}

/** Needs you counts of the owner's own items, or with `teammate` theirs on their shared bot alone. */
export async function listedNeedsYouFacts(
  runtime: OrcaRuntimeService,
  options: BotNeedsYouCountOptions = {}
) {
  const { teammate } = options
  const needsYou = await runtime.botItems.needsYouCounts(Date.now(), options)
  // A failed count says nothing, so a window keeps the counts it has.
  return needsYou
    ? {
        needsYou: teammate
          ? { [teammate.botId]: needsYou.counts[teammate.botId] ?? 0 }
          : needsYou.counts,
        needsYouAt: needsYou.at,
        ...(needsYou.othersLast
          ? {
              needsYouOthersLast: teammate
                ? { [teammate.botId]: needsYou.othersLast[teammate.botId] ?? 0 }
                : needsYou.othersLast
            }
          : {}),
        ...(needsYou.staleInMs !== undefined ? { needsYouStaleInMs: needsYou.staleInMs } : {})
      }
    : {}
}

export async function listedBotsFacts(
  runtime: OrcaRuntimeService,
  legacy: boolean,
  bots: Bot[],
  viewer: string
) {
  const db = runtime.getExistingOrchestrationDb()
  const linkedBots = new Set(
    db?.db
      .prepare('SELECT DISTINCT bot_id FROM bot_chat_workspaces')
      .all()
      .map((row) => row.bot_id)
  )
  return {
    bots: bots.map((bot) => ({
      ...bot,
      itemsSeen: itemsSeenForViewer(viewer, bot),
      // An empty map tells clients this host keeps item marks.
      itemActivityMarks: bot.itemActivityMarks ?? {},
      // Folded phone rows only need a tree for agents with a saved assignment.
      hasChatWorkspaceLinks: linkedBots.has(bot.id)
    })),
    // The agents showing a paired server's prompt, so each row says so without reading its chats.
    ...(db ? { pairedServerAskBotIds: listPairedServerPromptBotIds(db) } : {}),
    ...(await listedNeedsYouFacts(runtime, { legacy })),
    waits: listBotWaits(runtime.listAutomationsForScope().automations, (ids) =>
      runtime.listAutomationRunsByAutomation(ids)
    )
  }
}
