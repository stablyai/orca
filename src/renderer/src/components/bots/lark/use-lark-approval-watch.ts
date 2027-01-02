// While an app waits for its admin or for its last manual step, asks the host how far it is.
import { useEffect, type Dispatch, type RefObject } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '#shared/bot-types'
import { pollManualFinish } from './BotLarkManualFinishStep'
import { probeLarkApproval } from './lark-approval-probe'
import type { LarkSetupEvent, LarkSetupStep } from './lark-setup-step'

export function useLarkApprovalWatch(
  hostId: Bot['hostId'],
  open: boolean,
  step: LarkSetupStep,
  dispatch: Dispatch<LarkSetupEvent>,
  attemptRef: RefObject<number>,
  approvalRef: RefObject<{ seq: number; inFlight: boolean }>
): void {
  const watch =
    step.kind === 'pending-admin' || step.kind === 'pending-enable' || step.kind === 'manual-finish'
      ? step
      : null
  useEffect(() => {
    if (!open || !watch) {
      return undefined
    }
    const attempt = attemptRef.current
    const guarded: typeof dispatch = (action) => {
      if (attemptRef.current === attempt) {
        dispatch(action)
      }
    }
    return installWindowVisibilityInterval({
      intervalMs: watch.kind === 'manual-finish' ? 2_000 : 10_000,
      run: async () => {
        await (watch.kind === 'manual-finish'
          ? pollManualFinish(hostId, watch, guarded)
          : probeLarkApproval(hostId, watch, guarded, false, approvalRef))
      }
    })
  }, [approvalRef, attemptRef, dispatch, hostId, open, watch])
}
