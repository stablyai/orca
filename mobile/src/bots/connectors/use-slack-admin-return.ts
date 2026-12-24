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
  // The computer is often reached again only some seconds after the phone is back.
  const away = useRef(false)
  useEffect(() => {
    if (teamId === null) {
      away.current = false
      return
    }
    if (!online) {
      away.current = true
      return
    }
    const onReturn = () => {
      if (away.current) {
        away.current = false
        void onCheck(teamId)
      }
    }
    if (AppState.currentState === 'active') {
      onReturn()
    }
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        away.current = true
      } else if (state === 'active') {
        onReturn()
      }
    })
    return () => change.remove()
  }, [teamId, online])
}
