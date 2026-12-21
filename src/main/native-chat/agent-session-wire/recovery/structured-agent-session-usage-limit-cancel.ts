import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'

async function updateUsageLimitCancel(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  input: { sessionId: string; turnItemId: string; resetsAt: number }
  write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>
  allowSwitch: boolean
}): Promise<void> {
  const { deps, holds, cold, activeCut, input, write, allowSwitch } = args
  await deps.serialize(input.sessionId, async () => {
    const read = activeCut(input.sessionId, await cold.read(input.sessionId, true))
    const cut = read && holds.withSwitchReset(input.sessionId, read)
    const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === input.turnItemId
    if (!cut || (identity(cut) !== identity(input) && !switched)) {
      return
    }
    await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
    if (allowSwitch) {
      const provider = deps.host.store.getRecord(input.sessionId)?.provider
      deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
    }
    deps.publish(input.sessionId)
  })
}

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

  // Main's cancel step; this file only pairs it into cancel and resume.
  const updateCancel = (
    update: UsageLimitCancelInput,
    write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>,
    allowSwitch: boolean
  ): Promise<void> =>
    updateUsageLimitCancel({
      deps,
      holds,
      cold,
      activeCut: input.activeCut,
      input: update,
      write,
      allowSwitch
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
