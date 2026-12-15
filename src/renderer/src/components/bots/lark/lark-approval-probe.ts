// "Check again" probe for a Feishu/Lark setup dialog step that waits on the app or its scope.
import type React from 'react'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import type { Bot } from '../../../../../shared/bot-types'
import type { LarkSetupStep, reduceLarkSetupStep } from './lark-setup-step'

export type PendingApprovalStep = Extract<
  LarkSetupStep,
  { kind: 'pending-admin' | 'pending-enable' }
>

/** Only the newest request may dispatch; a slow overlap reports the older state, not its own. */
export async function probeLarkApproval(
  hostId: Bot['hostId'],
  step: PendingApprovalStep,
  dispatch: React.Dispatch<Parameters<typeof reduceLarkSetupStep>[1]>,
  showError: boolean,
  stateRef: React.RefObject<{ seq: number; inFlight: boolean }>
): Promise<void> {
  if (!showError && stateRef.current.inFlight) {
    return
  }
  const seq = ++stateRef.current.seq
  stateRef.current.inFlight = true
  try {
    const res = await botLarkCalls(hostId).checkApproval({ appId: step.app.appId })
    if (stateRef.current.seq !== seq) {
      return
    }
    if (!res.ok) {
      if (showError) {
        dispatch({ type: 'error', error: res.error })
      }
      return
    }
    const { status, groupMsgStatus, appEnabled } = res.value
    const shown = step.kind === 'pending-enable' ? 'pending_enable' : 'pending_admin'
    if (status !== 'auth_error' && status !== shown) {
      void refreshBotLark(hostId)
      const app = { ...step.app, groupMsgStatus, ...(appEnabled !== undefined && { appEnabled }) }
      dispatch({ type: status, app })
    }
  } finally {
    if (stateRef.current.seq === seq) {
      stateRef.current.inFlight = false
    }
  }
}
