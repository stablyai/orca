import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'

type UsageLimitCancelInput = { sessionId: string; turnItemId: string; resetsAt: number }

/** Cancels or resumes a cut's automatic continue; only a person's cancellation survives restart. */
export function createUsageLimitCancel(input: {
  deps: UsageLimitSweepDeps
  cold: UsageLimitColdCuts
  holds: UsageLimitAccountHolds
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  cancelling: Set<string>
}): {
  cancel: (input: UsageLimitCancelInput) => Promise<void>
  resume: (input: UsageLimitCancelInput) => Promise<void>
} {
  const { deps, cold, holds } = input

  const updateCancel = (
    update: UsageLimitCancelInput,
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch: boolean
  ): Promise<void> =>
    deps.serialize(update.sessionId, async () => {
      const read = input.activeCut(update.sessionId, await cold.read(update.sessionId, true))
      const cut = read && holds.withSwitchReset(update.sessionId, read)
      const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === update.turnItemId
      if (!cut || (identity(cut) !== identity(update) && !switched)) {
        return
      }
      await write(update.sessionId, { turnItemId: update.turnItemId, resetsAt: update.resetsAt })
      if (allowSwitch) {
        const provider = deps.host.store.getRecord(update.sessionId)?.provider
        deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
      }
      deps.publish(update.sessionId)
    })

  return {
    cancel: (update) => {
      const key = JSON.stringify([update.sessionId, identity(update)])
      input.cancelling.add(key)
      return updateCancel(update, deps.host.store.cancelUsageLimitContinue, false).finally(() =>
        input.cancelling.delete(key)
      )
    },
    resume: (update) => updateCancel(update, deps.host.store.clearUsageLimitContinueCancel, true)
  }
}
