// What bots.list carries beyond each bot's record: active waits, paired server prompts, and visible
// Needs you counts with their snapshot and refresh times.
import { listBotWaits } from '#shared/bots/automations/bot-list-waits'
import { BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import { listPairedServerPromptBotIds } from '../../../../orchestration/db/federation/paired-server-asks-store'
import type { RpcContext } from '../../../core'
import type { BotNeedsYouCountOptions } from '../../../../../bots/items/bot-items-ops'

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
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'botItems'> } },
  options: BotNeedsYouCountOptions = {}
) {
  const { teammate } = options
  const needsYou = await runtime.parts.bots.botItems.needsYouCounts(Date.now(), options)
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

export async function listedBotsFacts(runtime: OrcaRuntimeService, legacy: boolean) {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  return {
    // The agents showing a paired server's prompt, so each row says so without reading its chats.
    ...(db ? { pairedServerAskBotIds: listPairedServerPromptBotIds(db) } : {}),
    ...(await listedNeedsYouFacts(runtime, { legacy })),
    waits: listBotWaits(runtime.parts.commands.automations.listForScope().automations, (ids) =>
      runtime.parts.commands.automations.listRunsByAutomation(ids)
    )
  }
}
