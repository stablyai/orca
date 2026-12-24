// Slack doesn't say what the admin decided, so the setup asks when the person comes back to the window.
import { useEffect, useEffectEvent } from 'react'
import type { SlackAdminStep } from '../../../../../shared/bots/slack-orca-setup'
import type { BotSlackSetupStep } from './slack-setup-step'

// Switching between windows doesn't ask each time.
const CHECK_GAP_MS = 10_000

export function useSlackAdminReturn(
  step: BotSlackSetupStep,
  check: (step: SlackAdminStep) => Promise<void>
): void {
  const waiting = step.kind === 'admin' && step.approval === 'requested' ? step : null
  const teamId = waiting?.teamId ?? null
  const onCheck = useEffectEvent(() => {
    if (waiting) {
      void check(waiting)
    }
  })
  useEffect(() => {
    if (teamId === null) {
      return
    }
    let last = -Infinity
    const onFocus = (): void => {
      if (Date.now() - last >= CHECK_GAP_MS) {
        last = Date.now()
        onCheck()
      }
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [teamId])
}
