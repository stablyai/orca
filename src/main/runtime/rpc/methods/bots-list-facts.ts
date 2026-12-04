// What bots.list carries beyond each bot's record: active waits and visible Needs you counts for
// desktop and phone. The count has a snapshot time and the next time it needs refreshing.
import { listBotWaits } from '../../../../shared/bots/bot-list-waits'
import type { OrcaRuntimeService } from '../../orca-runtime'

export async function listedBotsFacts(runtime: OrcaRuntimeService) {
  const needsYou = await runtime.botItems.needsYouCounts(Date.now())
  return {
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
