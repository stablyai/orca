// What bots.list carries beyond each bot's record: active waits and visible Needs you counts for
// desktop and phone. The count has a snapshot time and the next time it needs refreshing.
import { listBotWaits } from '../../../../shared/bots/bot-list-waits'
import { BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'

export function needsLegacyBotCounts({
  pairedDeviceId,
  clientCapabilities
}: Pick<RpcContext, 'pairedDeviceId' | 'clientCapabilities'>): boolean {
  return (
    pairedDeviceId !== undefined &&
    !clientCapabilities?.includes(BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY)
  )
}

export async function listedBotsFacts(runtime: OrcaRuntimeService, legacy: boolean) {
  const needsYou = await runtime.botItems.needsYouCounts(Date.now(), legacy)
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
