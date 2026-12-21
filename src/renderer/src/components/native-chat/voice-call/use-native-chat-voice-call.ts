import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { checkSpeechModelUpdate } from '@/components/dictation/speech-model-update-check'
import {
  openVoiceSettings,
  showDictationDisabledToast,
  showDictationNoModelToast,
  showDictationStartErrorToast,
  showSpeechErrorToast
} from '@/components/dictation/dictation-toasts'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  NATIVE_CHAT_VOICE_CALL_START_EVENT,
  takeNativeChatVoiceCallRequest
} from './native-chat-voice-call-events'
import { createSystemVoiceCallSpeaker } from './voice-call-speaker'
import { trimForSpeech, voiceCallChatLanguage, voiceCallReplyText } from './voice-call-spoken-text'
import { useVoiceCallListener } from './use-voice-call-listener'
import { waitUntil } from './voice-call-wait'
import {
  hangUpNativeChatCliVoiceCall,
  startNativeChatCliVoiceCall,
  toggleNativeChatCliVoiceCallMute,
  useNativeChatCliVoiceCallMutePending,
  useNativeChatCliVoiceCallMuted,
  useNativeChatCliVoiceCallPhase,
  type NativeChatCliVoiceCallTarget
} from './native-chat-cli-voice-call'

export type NativeChatVoiceCallPhase = 'connecting' | 'listening' | 'thinking' | 'speaking'

export type NativeChatVoiceCall = {
  /** null when no call is live. */
  phase: NativeChatVoiceCallPhase | null
  /** The caller's words in the current turn, as transcribed so far. */
  heard: string
  muted: boolean
  /** False while a terminal call connects: it can be muted only once it listens. */
  canMute: boolean
  available: boolean
  start: (greeting?: string) => void
  hangUp: () => void
  toggleMute: () => void
}

type ChatTurnState = {
  isWorking: boolean
  messages: readonly NativeChatMessage[]
  submissions: readonly Pick<AgentJournalSubmission, 'clientMessageId' | 'dispatchState'>[]
  send: (text: string) => boolean | 'queued' | Promise<boolean>
}

// The agent may take a moment to pick a sent message up; past this the call listens again.
const TURN_START_TIMEOUT_MS = 30_000
// The reply's last text can land just after the turn reports it ended.
const REPLY_SETTLE_MS = 1500

function showModelSetupToast(): void {
  toast(
    translate(
      'components.native-chat.voiceCall.modelNotReady',
      'Download the speech model in Settings > Voice to start a call.'
    ),
    {
      action: {
        label: translate(
          'auto.components.dictation.DictationController.bb7f599ee7',
          'Open Settings'
        ),
        onClick: openVoiceSettings
      }
    }
  )
}

/** A hands-free voice loop with the chat: listen, send, wait for the turn, read the reply aloud. */
export function useNativeChatVoiceCall(
  sessionId: string,
  turn: ChatTurnState,
  /** Set for Claude chats: the call is Claude Code's own `/voice call`, in a terminal copy. */
  cliTarget: NativeChatCliVoiceCallTarget | null = null
): NativeChatVoiceCall {
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings != null)
  const [phase, setPhase] = useState<NativeChatVoiceCallPhase | null>(null)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(false)
  const callRef = useRef<AbortController | null>(null)
  const cliPhase = useNativeChatCliVoiceCallPhase(sessionId)
  // A terminal call outlives this chat's mount, so its mute lives with it.
  const cliMuted = useNativeChatCliVoiceCallMuted(sessionId)
  // Claude Code owns the microphone: the mute button waits for its host to take the keys.
  const cliMutePending = useNativeChatCliVoiceCallMutePending(sessionId)
  const turnRef = useRef(turn)
  const [speaker] = useState(createSystemVoiceCallSpeaker)
  const hangUpRef = useRef<() => void>(() => undefined)
  const listener = useVoiceCallListener(sessionId, (error) => {
    showSpeechErrorToast(error)
    hangUpRef.current()
  })
  const { listen, release } = listener

  useEffect(() => {
    turnRef.current = turn
  })

  const hangUp = useCallback(() => {
    const call = callRef.current
    if (!call) {
      return
    }
    callRef.current = null
    call.abort()
    speaker.cancel()
    release()
    setPhase(null)
  }, [release, speaker])

  useEffect(() => {
    hangUpRef.current = hangUp
  }, [hangUp])

  /** Sends the caller's words; resolves to the id their message takes in the chat, or null if refused. */
  const sendTurn = useCallback(async (text: string, signal: AbortSignal) => {
    const sentBefore = new Set(
      turnRef.current.submissions.map((submission) => submission.clientMessageId)
    )
    if ((await turnRef.current.send(text)) === false) {
      return null
    }
    const ours = () =>
      turnRef.current.submissions.find((submission) => !sentBefore.has(submission.clientMessageId))
    await waitUntil(() => ours() !== undefined, signal, TURN_START_TIMEOUT_MS)
    const submission = ours()
    return submission ? agentJournalSubmissionKey(submission.clientMessageId) : null
  }, [])

  const runCall = useCallback(
    async (signal: AbortSignal, greeting: string | undefined) => {
      const say = async (text: string): Promise<void> => {
        setPhase('speaking')
        await speaker.speak(text, signal, voiceCallChatLanguage(turnRef.current.messages))
        signal.throwIfAborted()
      }
      if (greeting?.trim()) {
        await say(trimForSpeech(greeting.trim()))
      }
      while (!signal.aborted) {
        await waitUntil(() => !mutedRef.current, signal)
        const heard = await listen(
          signal,
          () => mutedRef.current,
          () => setPhase('listening')
        )
        if (!heard) {
          continue
        }
        setPhase('thinking')
        const sentMessageId = await sendTurn(heard, signal)
        if (!sentMessageId) {
          continue
        }
        const reply = (): string => voiceCallReplyText(turnRef.current.messages, sentMessageId)
        // A queued send has no place in the conversation until the agent takes it.
        const delivered = (): boolean =>
          turnRef.current.messages.some((message) => message.id === sentMessageId)
        const rejected = (): boolean =>
          turnRef.current.submissions.some(
            (submission) =>
              agentJournalSubmissionKey(submission.clientMessageId) === sentMessageId &&
              submission.dispatchState === 'rejected'
          )
        await waitUntil(() => rejected() || delivered(), signal)
        if (rejected()) {
          continue
        }
        await waitUntil(
          () => turnRef.current.isWorking || reply() !== '',
          signal,
          TURN_START_TIMEOUT_MS
        )
        await waitUntil(() => !turnRef.current.isWorking, signal)
        await waitUntil(() => reply() !== '', signal, REPLY_SETTLE_MS)
        const text = reply()
        if (text) {
          await say(text)
        }
      }
    },
    [listen, sendTurn, speaker]
  )

  const start = useCallback(
    (greeting?: string) => {
      if (callRef.current) {
        return
      }
      const greet = greeting?.trim()
      const sayGreeting = greet
        ? (signal: AbortSignal) =>
            speaker.speak(
              trimForSpeech(greet),
              signal,
              voiceCallChatLanguage(turnRef.current.messages)
            )
        : undefined
      if (cliTarget && startNativeChatCliVoiceCall(cliTarget, sayGreeting)) {
        return
      }
      if (!voice?.sttModel) {
        showDictationNoModelToast()
        return
      }
      if (!voice.enabled) {
        showDictationDisabledToast()
        return
      }
      const call = new AbortController()
      callRef.current = call
      mutedRef.current = false
      setMuted(false)
      setPhase('connecting')
      void (async () => {
        if (await checkSpeechModelUpdate(voice)) {
          showModelSetupToast()
          return
        }
        await runCall(call.signal, greeting)
      })()
        .catch((error: unknown) => {
          if (!call.signal.aborted) {
            showDictationStartErrorToast(String(error))
          }
        })
        .finally(() => {
          if (callRef.current === call) {
            hangUp()
          }
        })
    },
    [voice, runCall, hangUp, cliTarget, speaker]
  )

  const toggleMute = useCallback(() => {
    if (toggleNativeChatCliVoiceCallMute(sessionId)) {
      return
    }
    mutedRef.current = !mutedRef.current
    setMuted(mutedRef.current)
  }, [sessionId])

  // Leaving the chat, or the pane switching to another chat, ends the call and frees the mic.
  // A terminal call is not ended here: showing its terminal remounts the chat.
  useEffect(() => hangUp, [sessionId, hangUp])

  const hangUpCall = useCallback(() => {
    hangUpNativeChatCliVoiceCall(sessionId)
    hangUp()
  }, [sessionId, hangUp])

  useEffect(() => {
    // The request is held module-wide, so taking it both checks the chat and claims it. Before
    // settings load it stays held, for as long as it lives, and this runs again once they do.
    const onRequest = (): void => {
      if (!settingsLoaded) {
        return
      }
      const request = takeNativeChatVoiceCallRequest(sessionId)
      if (request) {
        start(request.greeting)
      }
    }
    onRequest()
    document.addEventListener(NATIVE_CHAT_VOICE_CALL_START_EVENT, onRequest)
    return () => document.removeEventListener(NATIVE_CHAT_VOICE_CALL_START_EVENT, onRequest)
  }, [sessionId, start, settingsLoaded])

  const available = cliTarget !== null || (voice?.enabled === true && Boolean(voice.sttModel))
  const { heard } = listener
  return useMemo(
    () => ({
      phase: cliPhase ?? phase,
      heard,
      muted: cliPhase ? cliMuted : muted,
      canMute: cliPhase ? cliPhase !== 'connecting' && !cliMutePending : true,
      available,
      start,
      hangUp: hangUpCall,
      toggleMute
    }),
    [
      cliPhase,
      cliMuted,
      cliMutePending,
      phase,
      heard,
      muted,
      available,
      start,
      hangUpCall,
      toggleMute
    ]
  )
}
