import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { voiceCallSpokenText } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'
import { dispatchDictationControl } from '../../dictation/dictation-control-events'
import { subscribeDictationMeter } from '../../dictation/dictation-meter-store'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { readReplySpeech, subscribeReplySpeech } from './reply-speech-player'
import {
  readReplySpeechVoice,
  speakText,
  useSpeechVoices,
  type SpeechPlayback
} from './voice-call-speech-playback'

export type BotVoiceCallPhase = 'off' | 'listening' | 'waiting' | 'speaking'

// The pause after speech that ends the user's turn.
const END_OF_TURN_MS = 1500
// A send that never starts a turn (an empty transcript) goes back to listening after this long.
const NO_TURN_TIMEOUT_MS = 8000
// The transcript can trail the turn's end: wait this long for the reply's words before giving up.
const REPLY_WAIT_MS = 20000
// Speak once the reply has stopped changing for this long, so a half-saved reply isn't read.
const REPLY_SETTLE_MS = 600
// A reply with nothing to say aloud (only code, a table or an image) gets this long to gain words.
const UNSPOKEN_REPLY_WAIT_MS = 3000

/**
 * The assistant's words since the chat's last user message, ready to speak, keyed by the last reply
 * row's id. The text is empty when the reply has nothing to say aloud; null means no reply yet.
 */
function replySinceLastUserMessage(
  messages: readonly NativeChatMessage[]
): { key: string; text: string } | null {
  const lastUser = messages.findLastIndex((message) => message.role === 'user')
  const replies = messages.slice(lastUser + 1).filter((message) => message.role === 'assistant')
  const text = replies
    .map((message) => voiceCallSpokenText(nativeChatMessageCopyText(message)))
    .filter(Boolean)
    .join(' ')
  const last = replies.at(-1)
  return last ? { key: last.id, text } : null
}

function lastUserMessageId(messages: readonly NativeChatMessage[]): string | null {
  return messages.findLast((message) => message.role === 'user')?.id ?? null
}

export type BotVoiceCall = {
  phase: BotVoiceCallPhase
  muted: boolean
  /** No system voices: the call can't speak, so it isn't offered. */
  unavailable: boolean
  start: () => void
  end: () => void
  toggleMute: () => void
  /** Cuts the spoken reply short and listens again. */
  skipSpeaking: () => void
}

/**
 * A spoken back-and-forth in a bot chat: dictation hears the user, a pause sends the words,
 * and the bot's reply is read aloud once its turn ends; then it listens again.
 */
export function useBotVoiceCall({
  messages,
  isWorking,
  textareaRef,
  send
}: {
  messages: readonly NativeChatMessage[]
  isWorking: boolean
  textareaRef: RefObject<NativeChatComposerInput | null>
  send: () => void
}): BotVoiceCall {
  const [phase, setPhase] = useState<BotVoiceCallPhase>('off')
  const [muted, setMuted] = useState(false)
  const voices = useSpeechVoices()
  // Still turning the user's words into text: the send waits for it.
  const transcribing = useAppStoreKey('dictationState', (dictation) => dictation === 'stopping')
  const playbackRef = useRef<SpeechPlayback | null>(null)
  // The last user message before this turn's send; a newer one means the send landed.
  const sentAfterRef = useRef<string | null>(null)
  const turnStartedRef = useRef(false)

  const startDictation = useCallback(() => {
    textareaRef.current?.focus()
    dispatchDictationControl('start')
  }, [textareaRef])

  /** Back to the user's turn; the mic opens unless the call is muted. */
  const listenAgain = useCallback(() => {
    setPhase('listening')
    if (!muted) {
      startDictation()
    }
  }, [muted, startDictation])
  const listenAgainFromEffect = useEffectEvent(() => listenAgain())

  const start = useCallback(() => {
    setMuted(false)
    setPhase('listening')
    startDictation()
  }, [startDictation])

  const end = useCallback(() => {
    playbackRef.current?.cancel()
    playbackRef.current = null
    if (phase === 'listening' && !muted) {
      dispatchDictationControl('cancel')
    }
    setPhase('off')
  }, [phase, muted])

  const toggleMute = useCallback(() => {
    if (phase === 'listening') {
      if (muted) {
        startDictation()
      } else {
        dispatchDictationControl('cancel')
      }
    }
    setMuted(!muted)
  }, [phase, muted, startDictation])

  const skipSpeaking = useCallback(() => {
    playbackRef.current?.cancel()
    playbackRef.current = null
    listenAgain()
  }, [listenAgain])

  const sendTurn = useEffectEvent(() => {
    sentAfterRef.current = lastUserMessageId(messages)
    turnStartedRef.current = false
    setPhase('waiting')
    send()
  })

  // Listening: once the user has spoken, a pause sends what dictation heard. Dictation ending
  // on its own (its silence limit, or the pill's stop) mutes the call rather than leaving a dead mic.
  useEffect(() => {
    if (phase !== 'listening' || muted) {
      return undefined
    }
    let heard = false
    let sending = false
    let pause: ReturnType<typeof setTimeout> | undefined
    const unsubscribeMeter = subscribeDictationMeter((meter) => {
      if (meter.isSpeaking) {
        heard = true
        clearTimeout(pause)
        pause = undefined
      } else if (heard && pause === undefined) {
        pause = setTimeout(() => {
          sending = true
          sendTurn()
        }, END_OF_TURN_MS)
      }
    })
    // Another reply read aloud (or a voice preview) would be heard as the user, so the call mutes.
    const unsubscribeSpeech = subscribeReplySpeech(() => {
      if (readReplySpeech().status === 'speaking') {
        dispatchDictationControl('cancel')
        setMuted(true)
      }
    })
    let was = useAppStore.getState().dictationState
    const unsubscribeDictation = subscribeAppStoreKeys(['dictationState'], () => {
      const now = useAppStore.getState().dictationState
      if (
        !sending &&
        (was === 'listening' || was === 'starting') &&
        (now === 'idle' || now === 'error')
      ) {
        setMuted(true)
      }
      was = now
    })
    return () => {
      clearTimeout(pause)
      unsubscribeMeter()
      unsubscribeSpeech()
      unsubscribeDictation()
    }
  }, [phase, muted])

  const speak = useEffectEvent((reply: { key: string; text: string }) => {
    setPhase('speaking')
    const { voice, rate } = readReplySpeechVoice()
    const playback = speakText(reply.key, reply.text, voice, rate)
    playbackRef.current = playback
    void playback.done.then((how) => {
      if (playbackRef.current !== playback) {
        return
      }
      playbackRef.current = null
      if (how === 'replaced') {
        // Another reply is being read now; opening the mic would hear it, so the call waits muted.
        setMuted(true)
        setPhase('listening')
      } else {
        listenAgainFromEffect()
      }
    })
  })

  // Waiting: the bot's turn starts, then ends, and its reply is spoken once its words have settled.
  useEffect(() => {
    if (phase !== 'waiting') {
      return undefined
    }
    if (isWorking) {
      turnStartedRef.current = true
      return undefined
    }
    // Until the sent message lands, the transcript's last reply is the previous turn's.
    const landed = lastUserMessageId(messages) !== sentAfterRef.current
    const reply = landed ? replySinceLastUserMessage(messages) : null
    if (!reply && transcribing) {
      // The message hasn't been sent yet; a slow transcription must not end the wait for it.
      return undefined
    }
    if (!turnStartedRef.current && !reply) {
      // Nothing sent (an empty transcript), or the turn hasn't shown as working yet.
      const timer = setTimeout(() => listenAgainFromEffect(), NO_TURN_TIMEOUT_MS)
      return () => clearTimeout(timer)
    }
    if (!reply) {
      const timer = setTimeout(() => listenAgainFromEffect(), REPLY_WAIT_MS)
      return () => clearTimeout(timer)
    }
    if (!reply.text) {
      const timer = setTimeout(() => listenAgainFromEffect(), UNSPOKEN_REPLY_WAIT_MS)
      return () => clearTimeout(timer)
    }
    // Each transcript change re-runs this effect and restarts the wait.
    const timer = setTimeout(() => speak(reply), REPLY_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [phase, isWorking, messages, transcribing])

  // Leaving the chat, or hiding its tab, ends the call; nothing may reopen the mic behind the user.
  const endOnLeave = useEffectEvent(() => {
    const playback = playbackRef.current
    playbackRef.current = null
    playback?.cancel()
    if (phase === 'listening' && !muted) {
      dispatchDictationControl('cancel')
    }
    setPhase('off')
  })
  useEffect(() => () => endOnLeave(), [])

  const unavailable = voices.length === 0
  return useMemo(
    () => ({ phase, muted, unavailable, start, end, toggleMute, skipSpeaking }),
    [phase, muted, unavailable, start, end, toggleMute, skipSpeaking]
  )
}
