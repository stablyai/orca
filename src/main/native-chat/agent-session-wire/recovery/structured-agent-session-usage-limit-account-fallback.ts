import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'

export async function switchUsageLimitAccount(args: {
  deps: UsageLimitContinueDeps
  id: string
  cut: HostUsageLimitCut
  currentCut: () => Promise<HostUsageLimitCut | null>
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
}): Promise<boolean> {
  const { deps, id, cut } = args
  const record = deps.host.store.getRecord(id)
  const prepare = deps.host.usageLimitAutoContinue?.prepareAccountFallback
  if (!record || !prepare) {
    return false
  }
  try {
    const apply = await prepare(record, cut.turnEndedAt)
    if (!apply) {
      return false
    }
    return await deps.serialize(id, async () => {
      const current = await args.currentCut()
      const latest = deps.host.store.getRecord(id)
      if (
        !current ||
        !latest ||
        switchFreeIdentity(current) !== switchFreeIdentity(cut) ||
        !args.continuable(id, current) ||
        latest.provider !== record.provider ||
        latest.lease.runtimeFence !== record.lease.runtimeFence ||
        latest.pendingProviderSwitch ||
        latest.rewind?.phase === 'prepared' ||
        latest.rewind?.phase === 'provider-succeeded' ||
        latest.conversationCommand?.phase === 'prepared' ||
        latest.conversationCommand?.state === 'unknown' ||
        (cut.fence !== undefined && (await deps.agentHasOpenWork?.(id, cut.fence)))
      ) {
        return false
      }
      if (!args.continuable(id, current)) {
        return false
      }
      return apply()
    })
  } catch (error) {
    deps.host.logger.warn('usage-limit account fallback failed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
    return false
  }
}
