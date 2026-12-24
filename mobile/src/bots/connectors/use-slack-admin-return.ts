// Slack doesn't say what the admin decided, so the setup asks when the person comes back to the app.
import { useEffect, useEffectEvent, useRef } from 'react'
import { AppState } from 'react-native'
import type { PhoneSlackSetupStep } from './phone-slack-setup-step'

export function useSlackAdminReturn(
  step: PhoneSlackSetupStep,
  online: boolean,
  check: (teamId: string) => Promise<void>
): void {
  const teamId = step.kind === 'admin' && step.approval === 'requested' ? step.teamId : null
  const onCheck = useEffectEvent(check)
  const away = useRef(false)
  useEffect(() => {
    if (teamId === null) {
      return
    }
    // The computer is often reached again only some seconds after the phone is back.
    away.current ||= !online
    const onChange = (state: string | null | undefined) => {
      if (state === 'background') {
        away.current = true
      } else if (state === 'active' && online && away.current) {
        away.current = false
        void onCheck(teamId)
      }
    }
    onChange(AppState.currentState)
    const change = AppState.addEventListener('change', onChange)
    return () => change.remove()
  }, [teamId, online])
}
