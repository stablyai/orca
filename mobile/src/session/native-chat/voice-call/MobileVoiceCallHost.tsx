import type { ReactNode } from 'react'
import { MobileVoiceCallContext } from './mobile-voice-call-context'
import { MobileVoiceCallBar } from './MobileVoiceCallBar'
import { useMobileVoiceCall, type MobileVoiceCallChat } from './use-mobile-voice-call'

/** Runs the chat's voice call, shows its bar above the composer and hands the composer its button. */
export function MobileVoiceCallHost({
  children,
  ...chat
}: MobileVoiceCallChat & { children: ReactNode }): React.JSX.Element {
  const call = useMobileVoiceCall(chat)
  return (
    <MobileVoiceCallContext value={call}>
      {call && call.phase !== 'off' ? <MobileVoiceCallBar call={call} /> : null}
      {children}
    </MobileVoiceCallContext>
  )
}
