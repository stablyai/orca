import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatMessageCopyText } from '../../../../../shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { voiceCallSpokenText } from '../../../../../shared/speech/voice-call/voice-call-spoken-text'
import {
  lastUserMessageId,
  voiceCallTurnReplies,
  type VoiceCallTurnSent
} from '../../../../../shared/speech/voice-call/voice-call-turn-replies'
import { dispatchDictationControl } from '../../dictation/dictation-control-events'
import { canStartDictation, isDictationUnderway } from '../../dictation/dictation-session-machine'
import { subscribeDictationMeter } from '../../dictation/dictation-meter-store'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { readReplySpeech, subscribeReplySpeech } from './reply-speech-player'
import {
  readReplySpeechVoice,
  speakText,
  useSpeechVoices,
  type SpeechPlayback
} from './voice-call-speech-playback'
import { startVoiceCallTurn, type VoiceCallTurn } from './voice-call-dictation-turn'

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

// Last started wins: one composer's call ends any other's.
let endOpenCall: (() => void) | null = null

/** The reply to this turn, ready to speak, keyed by its last row. Empty text has nothing to say aloud. */
function spokenReply(
  messages: readonly NativeChatMessage[],
  turn: VoiceCallTurnSent
): { key: string; text: string } | null {
  const answer = voiceCallTurnReplies(messages, turn)
  return (
    answer && {
      key: answer.replies.at(-1)!.id,
      text: answer.replies
        .map((message) => voiceCallSpokenText(nativeChatMessageCopyText(message)))
        .filter(Boolean)
        .join(' ')
    }
  )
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
  /** Sends these words alone, leaving the draft; false if the chat didn't take them. */
  send: (words: string) => Promise<boolean>
}): BotVoiceCall {
  const [phase, setPhase] = useState<BotVoiceCallPhase>('off')
  const [muted, setMuted] = useState(false)
  const voices = useSpeechVoices()
  // Still turning the user's words into text: the send waits for it.
  const transcribing = useAppStoreKey('dictationState', (dictation) => dictation === 'stopping')
  const playbackRef = useRef<SpeechPlayback | null>(null)
  // What this turn sent; its reply is the one to read.
  const sentRef = useRef<VoiceCallTurnSent>({ text: '', after: null })
  const turnStartedRef = useRef(false)

  const turnRef = useRef<VoiceCallTurn | null>(null)
  // Which call is open: a refusal can land after it was ended and started again.
  const callRef = useRef(0)

  /** Back to the user's turn; the mic opens unless the call is muted. */
  const listenAgain = useCallback(() => setPhase('listening'), [])
  const listenAgainFromEffect = useEffectEvent(() => listenAgain())

  const end = useCallback(() => {
    playbackRef.current?.cancel()
    playbackRef.current = null
    turnRef.current?.keep()
    callRef.current++
    setPhase('off')
  }, [])
  const endRef = useRef(end)
  const endThisCall = useCallback(() => endRef.current(), [])

  const start = useCallback(() => {
    if (endOpenCall !== endThisCall) {
      endOpenCall?.()
      endOpenCall = endThisCall
    }
    setMuted(false)
    setPhase('listening')
  }, [endThisCall])

  const toggleMute = useCallback(() => setMuted((value) => !value), [])

  const skipSpeaking = useCallback(() => {
    playbackRef.current?.cancel()
    playbackRef.current = null
    listenAgain()
  }, [listenAgain])

  const sendTurn = useEffectEvent((turn: VoiceCallTurn) => {
    const after = lastUserMessageId(messages)
    sentRef.current = { text: '', after }
    turnStartedRef.current = false
    setPhase('waiting')
    const sendWords = (words: string): Promise<boolean> => {
      sentRef.current = { text: words, after }
      return send(words)
    }
    const call = callRef.current
    turn.finish(sendWords, (heard) => {
      if (callRef.current !== call) {
        return
      }
      // Words that didn't go stay in the draft, and the call waits muted beside them.
      if (heard) {
        setMuted(true)
      }
      setPhase((value) => (value === 'off' ? value : 'listening'))
    })
  })

  // Listening: once the user has spoken, a pause sends what the call heard. Dictation ending
  // on its own (its silence limit, or the pill's stop) mutes the call rather than leaving a dead mic.
  useEffect(() => {
    if (phase !== 'listening' || muted) {
      return undefined
    }
    let turn: VoiceCallTurn | null = null
    let gone = false
    let underway = false
    let heard = false
    let sending = false
    let pause: ReturnType<typeof setTimeout> | undefined
    const begin = (): void => {
      if (gone || turn) {
        return
      }
      textareaRef.current?.focus()
      turn = startVoiceCallTurn()
      turnRef.current = turn
      if (!turn) {
        setMuted(true)
      }
    }
    const unsubscribeMeter = subscribeDictationMeter((meter) => {
      // Another dictation may still be finishing; its speech isn't this call's.
      if (!underway) {
        return
      }
      if (meter.isSpeaking) {
        heard = true
        clearTimeout(pause)
        pause = undefined
      } else if (heard && pause === undefined) {
        pause = setTimeout(() => {
          if (turn) {
            sending = true
            sendTurn(turn)
          }
        }, END_OF_TURN_MS)
      }
    })
    // Another reply read aloud (or a voice preview) would be heard as the user, so the call mutes.
    const unsubscribeSpeech = subscribeReplySpeech(() => {
      if (readReplySpeech().status === 'speaking') {
        setMuted(true)
      }
    })
    const unsubscribeDictation = subscribeAppStoreKeys(['dictationState'], () => {
      const now = useAppStore.getState().dictationState
      if (!turn) {
        if (now === 'idle') {
          queueMicrotask(begin)
        } else if (now === 'error') {
          setMuted(true)
        }
      } else if (isDictationUnderway(now)) {
        underway = true
      } else if (underway && !sending && (now === 'idle' || now === 'error')) {
        turn.keep()
        turn = null
        setMuted(true)
      }
    })
    const state = useAppStore.getState().dictationState
    if (state === 'error') {
      // A new start would discard the recording kept for Retry.
      setMuted(true)
    } else if (canStartDictation(state)) {
      begin()
    } else {
      // A dictation already running finishes into its draft, then the call listens.
      dispatchDictationControl('stop')
    }
    return () => {
      gone = true
      clearTimeout(pause)
      unsubscribeMeter()
      unsubscribeSpeech()
      unsubscribeDictation()
      if (turn && !sending) {
        turn.keep()
        dispatchDictationControl('cancel')
      }
    }
  }, [phase, muted, textareaRef])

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
        if (how === 'failed') {
          toast.error(
            translate('components.native-chat.voiceCall.unspoken', "Couldn't speak the reply.")
          )
        }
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
    const reply = sentRef.current.text ? spokenReply(messages, sentRef.current) : null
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
    end()
    if (endOpenCall === endThisCall) {
      endOpenCall = null
    }
  })
  useEffect(() => () => endOnLeave(), [])

  const unavailable = voices.length === 0
  return useMemo(
    () => ({ phase, muted, unavailable, start, end, toggleMute, skipSpeaking }),
    [phase, muted, unavailable, start, end, toggleMute, skipSpeaking]
  )
}
