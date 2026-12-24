// Slack doesn't say what the admin decided, so the setup asks when the person comes back to the window.
import { useEffect, useEffectEvent } from 'react'
import type { BotSlackSetupStep } from './slack-setup-step'

// Switching between windows doesn't ask each time.
const CHECK_GAP_MS = 10_000

export function useSlackAdminReturn(
  step: BotSlackSetupStep,
  check: (teamId: string) => Promise<void>
): void {
  const teamId = step.kind === 'admin' && step.approval === 'requested' ? step.teamId : null
  const onCheck = useEffectEvent(check)
  useEffect(() => {
    if (teamId === null) {
      return
    }
    let last = -Infinity
    const onFocus = (): void => {
      if (Date.now() - last >= CHECK_GAP_MS) {
        last = Date.now()
        void onCheck(teamId)
      }
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [teamId])
}
