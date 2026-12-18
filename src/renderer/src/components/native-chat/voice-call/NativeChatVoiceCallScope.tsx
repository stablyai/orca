import type { ReactNode } from 'react'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatVoiceCallContext } from './native-chat-voice-call-context'
import { useNativeChatVoiceCall } from './use-native-chat-voice-call'

/** Gives a structured chat's composer its voice call. */
export function NativeChatVoiceCallScope({
  controller,
  transport,
  children
}: {
  controller: Pick<
    Parameters<typeof useNativeChatVoiceCall>[1],
    'isWorking' | 'messages' | 'submissions'
  >
  transport: Pick<NativeChatStructuredComposerTransport, 'sessionId' | 'send'>
  children: ReactNode
}): React.JSX.Element {
  const voiceCall = useNativeChatVoiceCall(transport.sessionId, {
    isWorking: controller.isWorking,
    messages: controller.messages,
    submissions: controller.submissions,
    send: (text) => transport.send(text, [])
  })
  return (
    <NativeChatVoiceCallContext.Provider value={voiceCall}>
      {children}
    </NativeChatVoiceCallContext.Provider>
  )
}
