import type { ReactNode } from 'react'
import { MobileVoiceCallContext } from './mobile-voice-call-context'
import { MobileVoiceCallBar } from './MobileVoiceCallBar'
import { useMobileVoiceCall, type MobileVoiceCallChat } from './use-mobile-voice-call'

/** Runs the chat's voice call, shows its bar above the composer and hands the composer its button. */
export function MobileVoiceCallHost({
  children,
  member,
  offlineQueue,
  promptHeld,
  ...chat
}: Omit<MobileVoiceCallChat, 'blocked'> & {
  children: ReactNode
  member: boolean | undefined
  offlineQueue: { lockReason?: unknown; sends: readonly unknown[] }
  promptHeld: boolean
}): React.JSX.Element {
  // A spoken turn must not overtake messages still queued.
  const blocked =
    !!member || !!offlineQueue.lockReason || offlineQueue.sends.length > 0 || promptHeld
  const call = useMobileVoiceCall({ ...chat, blocked })
  return (
    <MobileVoiceCallContext value={call}>
      {call && call.phase !== 'off' ? <MobileVoiceCallBar call={call} /> : null}
      {children}
    </MobileVoiceCallContext>
  )
}
