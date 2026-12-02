// What bots.list carries about each bot beyond its record: its waits still waiting, for its row's line,
// its paired server prompts, and its Needs you items that aren't stale, for its row and a phone's Items count (when they were
// counted and when the next goes stale, so a window orders this against an items notice's counts).
import { listBotWaits } from '../../../../shared/bots/bot-list-waits'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { listPairedServerPromptBotIds } from '../../orchestration/db/federation/paired-server-asks-store'

export async function listedBotsFacts(runtime: OrcaRuntimeService) {
  const needsYou = await runtime.botItems.needsYouCounts(Date.now())
  const db = runtime.getExistingOrchestrationDb()
  return {
    // The agents showing a paired server's prompt, so each row says so without reading its chats.
    ...(db ? { pairedServerAskBotIds: listPairedServerPromptBotIds(db) } : {}),
    // A failed count says nothing, so a window keeps the counts it has.
    ...(needsYou
      ? {
          needsYou: needsYou.counts,
          needsYouAt: needsYou.at,
          needsYouOthersLast: needsYou.othersLast,
          ...(needsYou.staleInMs !== undefined ? { needsYouStaleInMs: needsYou.staleInMs } : {})
        }
      : {}),
    waits: listBotWaits(runtime.listAutomationsForScope().automations, (ids) =>
      runtime.listAutomationRunsByAutomation(ids)
    )
  }
}
