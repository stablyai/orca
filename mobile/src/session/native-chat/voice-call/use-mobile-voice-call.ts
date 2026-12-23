import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { createNonSecureContextUuid } from '../../../../../src/shared/identifiers/non-secure-context-uuid'
import { mobileMarkdownSpokenText } from '../../../components/markdown/parsing/mobile-markdown-spoken-text'
import {
  MobileDictationHostContext,
  type MobileDictationCallSink
} from '../../../dictation/mobile-dictation-host-context'
import { useReadAloudEngine } from '../../../platform/read-aloud/read-aloud'
import {
  playReadAloud,
  readAloudPlayingId,
  stopReadAloud,
  subscribeReadAloud
} from '../../../platform/read-aloud/read-aloud-turn'
import { voiceCallScreenLock } from '../../../platform/screen-awake/screen-awake'
import type { MobileNativeChatSendIntent } from '../composer/delivery/mobile-native-chat-send'
import { MobileNativeChatBotIdentityContext } from '../mobile-native-chat-bot-identity'
import { MobileVoiceCallMicContext, type MobileVoiceCall } from './mobile-voice-call-context'
import {
  createMobileVoiceCallSession,
  type MobileVoiceCallState
} from './mobile-voice-call-session'
import { whenDictationSettles } from './mobile-voice-call-mic-wait'

export type MobileVoiceCallChat = {
  sendSurfaceId: string
  messages: readonly NativeChatMessage[]
  /** The turn is running or waiting on the user, so its reply isn't finished. */
  working: boolean
  /** The chat can't take a message now. */
  blocked: boolean
  send: (text: string, intent: MobileNativeChatSendIntent) => Promise<boolean>
}

// Sent as a message of its own: the composer's draft and chips stay where they are.
function voiceTurnIntent(): MobileNativeChatSendIntent {
  return {
    message: true,
    queued: {
      id: createNonSecureContextUuid(),
      images: [],
      files: [],
      skills: [],
      skillOrigin: null
    }
  }
}

/** A bot chat's voice call over the screen's one mic and the chat's Read aloud voice. */
export function useMobileVoiceCall(chat: MobileVoiceCallChat): MobileVoiceCall | null {
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const listen = useContext(MobileVoiceCallMicContext)
  const host = useContext(MobileDictationHostContext)
  const engine = useReadAloudEngine()
  const available = bot !== null && listen !== null && host !== null && engine.available
  const [state, setState] = useState<MobileVoiceCallState>({ phase: 'off', muted: false })
  const latest = useRef({ chat, listen, host, engine })
  useLayoutEffect(() => {
    latest.current = { chat, listen, host, engine }
  })
  // The turn whose words are still owed, and whether its mic has been seen open.
  const openRef = useRef<{ sink: MobileDictationCallSink; seen: boolean } | null>(null)

  // Set while another dictation finishes into its draft, ahead of this call's first words.
  const waitingRef = useRef(false)

  const [session] = useState(() =>
    createMobileVoiceCallSession({
      whenMicFree: (ready) => {
        const current = latest.current.host
        if (!current) {
          ready()
          return () => {}
        }
        waitingRef.current = true
        const stopWaiting = whenDictationSettles(
          current,
          () => {
            waitingRef.current = false
            ready()
          },
          () => {
            waitingRef.current = false
            session.interrupted()
          }
        )
        return () => {
          waitingRef.current = false
          stopWaiting()
        }
      },
      listen: ({ deliver, failed }) => {
        const settle = (): void => {
          openRef.current = null
        }
        const sink: MobileDictationCallSink = {
          deliver: (text) => {
            settle()
            return deliver(text)
          },
          failed: () => {
            settle()
            failed()
          }
        }
        openRef.current = { sink, seen: false }
        const started = latest.current.listen?.(sink) === true
        if (!started) {
          settle()
        }
        return started
      },
      finishListening: () => latest.current.host?.stop(),
      cancelListening: () => {
        openRef.current = null
        void latest.current.host?.getDictation().cancel()
      },
      lastSpeechAt: () => latest.current.host?.getDictation().meter.lastSpeechAt() ?? 0,
      send: async (text) => {
        const { blocked, send } = latest.current.chat
        return !blocked && send(text, voiceTurnIntent())
      },
      speak: async (replyId, markdown) => {
        // Someone is dictating: speaking now would be recorded.
        if (latest.current.host?.getUnderway()) {
          return 'replaced'
        }
        const text = mobileMarkdownSpokenText(markdown)
        return text ? playReadAloud(latest.current.engine, replyId, text) : 'ended'
      },
      stopSpeaking: stopReadAloud,
      onChange: setState
    })
  )

  useEffect(() => {
    session.update(chat.messages, chat.working)
  }, [session, chat.messages, chat.working])

  const active = state.phase !== 'off'
  useEffect(() => {
    if (!active || !host) {
      return
    }
    const unsubscribeMic = host.subscribe(() => {
      const current = latest.current.host
      if (!current || waitingRef.current) {
        return
      }
      const open = openRef.current
      if (current.getUnderway()) {
        if (open && current.owner?.call === open.sink) {
          open.seen = true
        } else if (current.owner && !current.owner.call) {
          session.interrupted()
        }
      } else if (open?.seen) {
        // Its mic closed with no words: the dictation was cancelled.
        openRef.current = null
        session.interrupted()
      }
    })
    // Another reply read aloud would be heard as the user.
    const unsubscribeVoice = subscribeReadAloud(() => {
      if (openRef.current && readAloudPlayingId() !== null) {
        openRef.current = null
        void latest.current.host?.getDictation().cancel()
        session.interrupted()
      }
    })
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        session.end()
      }
    })
    voiceCallScreenLock.hold()
    return () => {
      unsubscribeMic()
      unsubscribeVoice()
      appState.remove()
      voiceCallScreenLock.release()
    }
  }, [active, host, session])

  // Leaving or hiding the chat ends the call; nothing may reopen the mic behind the user.
  useEffect(() => () => session.end(), [session, chat.sendSurfaceId, available])

  return useMemo(
    () =>
      available
        ? {
            ...state,
            start: () => {
              // Inside the tap: a voice that speaks later must be unlocked now.
              latest.current.engine.prime?.()
              session.start()
            },
            end: session.end,
            toggleMute: session.toggleMute,
            skipSpeaking: session.skipSpeaking
          }
        : null,
    [available, state, session]
  )
}
