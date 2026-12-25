import type { HostUsageLimitCut, SwitchReset } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  usageLimitCutDisposition,
  waitingForManualContinue,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'

/** Whether queued mail may go: automatic continue has ended, or a manual pick moved the cut off
 *  its failed account without granting the reset timer an early run. The caller still requires
 *  the selected account to be ready. */
export function usageLimitMailReleased(args: {
  deps: Pick<UsageLimitContinueDeps, 'host' | 'now'>
  holds: UsageLimitAccountHolds
  id: string
  cut: HostUsageLimitCut & SwitchReset
  continuable: boolean
  cancel: { turnItemId: string; resetsAt: number } | undefined
  attempt: UsageLimitContinueAttempt | undefined
}): boolean {
  return (
    waitingForManualContinue(args.deps, args.holds, args.id, args.cut) ||
    usageLimitCutDisposition({
      cut: args.cut,
      turnItemId: args.cut.turnItemId,
      continuable: args.continuable,
      cancel: args.cancel,
      attempt: args.attempt
    }) === 'ended'
  )
}
