import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_SESSION_CODEX_VOICE_RUNTIME_CAPABILITY,
  AGENT_SESSION_GEMINI_LIVE_VOICE_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  sendStructuredAgentSessionGeminiLiveInput,
  subscribeStructuredAgentSessionGeminiLive,
  subscribeStructuredAgentSessionVoice
} from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'
import { openMicrophoneCaptureStream } from '@/components/dictation/microphone-devices'
import { AGENT_SESSION_VOICE_NAME_PATTERN } from '../../../../../shared/agent-session/agent-session-voice-conversation'
import { isGeminiLiveVoiceName } from '../../../../../shared/agent-session/gemini-live-voice'
import type { LiveVoiceEngine } from '../../../../../shared/speech/speech-types'
import { CodexVoiceCall } from './codex-voice-call'
import { GeminiLiveVoiceCall } from './gemini-live-voice-call'
import type {
  NativeChatVoiceCallHandle,
  NativeChatVoiceCallState
} from './native-chat-voice-call-types'
import { noteCodexVoiceSource } from './codex-voice-catalog'
import {
  claimActiveVoiceCall,
  isDictationHoldingMicrophone,
  releaseActiveVoiceCall
} from './native-chat-voice-exclusivity'

export type NativeChatCodexVoice = {
  engine: LiveVoiceEngine
  /** `unavailable`: this chat's host has no relay for the chosen live voice engine. */
  availability: 'checking' | 'available' | 'unavailable'
  /** Dictation holds the microphone; voice waits for it to finish. */
  dictating: boolean
  /** Null before the first call and after a clean hang-up. */
  call: NativeChatVoiceCallState | null
  start: () => void
  stop: () => void
  setMuted: (muted: boolean) => void
  dismiss: () => void
}

export const NativeChatCodexVoiceContext = createContext<NativeChatCodexVoice | null>(null)

export function useNativeChatCodexVoiceControl(): NativeChatCodexVoice | null {
  return useContext(NativeChatCodexVoiceContext)
}

// An unreachable host is not a "no": ask again, since its recovery keeps the same environment.
const UNREACHABLE_PROBE_RETRY_MS = 30_000

function useVoiceRelayAvailability(
  environmentId: string | null,
  engine: LiveVoiceEngine
): NativeChatCodexVoice['availability'] {
  const capability =
    engine === 'gemini-live'
      ? AGENT_SESSION_GEMINI_LIVE_VOICE_RUNTIME_CAPABILITY
      : AGENT_SESSION_CODEX_VOICE_RUNTIME_CAPABILITY
  const probeKey = `${environmentId ?? 'local'}:${capability}`
  const [remote, setRemote] = useState<{
    key: string
    supported: boolean
    unreachable: boolean
  } | null>(null)
  const [probe, setProbe] = useState(0)
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    let current = true
    void runtimeEnvironmentSupportsCapabilities(environmentId, [capability]).then(
      ([supported]) => {
        if (current) {
          setRemote({ key: probeKey, supported: supported === true, unreachable: false })
        }
      },
      () => {
        if (current) {
          setRemote({ key: probeKey, supported: false, unreachable: true })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId, capability, probeKey, probe])
  const unreachable = remote?.key === probeKey && remote.unreachable
  useEffect(() => {
    if (!unreachable) {
      return
    }
    const retry = setTimeout(() => setProbe((count) => count + 1), UNREACHABLE_PROBE_RETRY_MS)
    return () => clearTimeout(retry)
  }, [unreachable, probe])
  if (environmentId === null) {
    return 'available'
  }
  return remote?.key !== probeKey ? 'checking' : remote.supported ? 'available' : 'unavailable'
}

/** Unified live voice flow: Codex WebRTC (default, Codex chats) or Gemini 4 Live (any structured chat). */
export function useNativeChatCodexVoice(args: {
  sessionId: string
  target: RuntimeClientTarget
  agent: string
  visible: boolean
}): NativeChatCodexVoice | null {
  const { sessionId, target, visible } = args
  const engine: LiveVoiceEngine = useAppStore(
    (store) => store.settings?.voice?.liveVoiceEngine ?? 'codex'
  )
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const availability = useVoiceRelayAvailability(environmentId, engine)
  const dictationState = useAppStore((store) => store.dictationState)
  const dictating = isDictationHoldingMicrophone(dictationState)
  const callRef = useRef<NativeChatVoiceCallHandle | null>(null)
  const callOwnerRef = useRef<symbol | null>(null)
  const [call, setCall] = useState<NativeChatVoiceCallState | null>(null)

  const stop = useCallback(() => {
    callRef.current?.stop()
    if (callOwnerRef.current) {
      releaseActiveVoiceCall(callOwnerRef.current)
      callOwnerRef.current = null
    }
  }, [])

  const start = useCallback(() => {
    if (callRef.current && callRef.current.current.phase !== 'ended') {
      return
    }
    if (isDictationHoldingMicrophone(useAppStore.getState().dictationState)) {
      return
    }
    const voice = useAppStore.getState().settings?.voice
    const activeEngine: LiveVoiceEngine = voice?.liveVoiceEngine ?? 'codex'
    const callTarget: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    const owner = Symbol('native-chat-voice-call')
    const openMicrophone = async (): Promise<MediaStream> =>
      (
        await openMicrophoneCaptureStream({
          preferredDeviceId: voice?.microphoneDeviceId ?? null,
          preferredDeviceLabel: voice?.microphoneDeviceLabel ?? null,
          getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
          enumerateDevices: () => navigator.mediaDevices.enumerateDevices()
        })
      ).stream

    let next: NativeChatVoiceCallHandle
    const onStateChange = (state: NativeChatVoiceCallState): void => {
      if (state.phase === 'ended') {
        releaseActiveVoiceCall(owner)
        if (callOwnerRef.current === owner) {
          callOwnerRef.current = null
        }
      }
      if (callRef.current === next) {
        setCall(state.phase === 'ended' && state.failure === null ? null : state)
      }
    }

    if (activeEngine === 'gemini-live') {
      const callId = createNonSecureContextUuid()
      const geminiVoice = isGeminiLiveVoiceName(voice?.geminiLiveVoice)
        ? voice.geminiLiveVoice
        : undefined
      next = new GeminiLiveVoiceCall(
        {
          openMicrophone,
          subscribe: (onEvent, onError, onClose) =>
            subscribeStructuredAgentSessionGeminiLive(
              callTarget,
              { sessionId, callId, ...(geminiVoice ? { voice: geminiVoice } : {}) },
              onEvent,
              onError,
              onClose
            ),
          sendAudio: async (pcmBase64) => {
            const { accepted } = await sendStructuredAgentSessionGeminiLiveInput(callTarget, {
              sessionId,
              callId,
              kind: 'audio',
              pcmBase64
            })
            if (!accepted) {
              throw new Error('Voice host stopped accepting audio')
            }
          },
          sendAudioStreamEnd: async () => {
            await sendStructuredAgentSessionGeminiLiveInput(callTarget, {
              sessionId,
              callId,
              kind: 'audio-stream-end'
            })
          }
        },
        onStateChange
      )
    } else {
      // A hand-edited value the host would refuse falls back to Codex's default instead.
      const codexVoice =
        voice?.codexVoice && AGENT_SESSION_VOICE_NAME_PATTERN.test(voice.codexVoice)
          ? voice.codexVoice
          : undefined
      next = new CodexVoiceCall(
        {
          openMicrophone,
          createPeer: () => new RTCPeerConnection(),
          createAudio: () => new Audio(),
          subscribe: (offerSdp, onEvent, onError, onClose) =>
            subscribeStructuredAgentSessionVoice(
              callTarget,
              { sessionId, offerSdp, ...(codexVoice ? { voice: codexVoice } : {}) },
              onEvent,
              onError,
              onClose
            )
        },
        onStateChange
      )
    }

    claimActiveVoiceCall(owner, () => next.stop())
    callOwnerRef.current = owner
    callRef.current = next
    setCall(next.current)
    void next.start()
  }, [sessionId, environmentId])

  // Settings lists voices from the Codex chat shown last, and asks again when it opens.
  const listVoices =
    engine === 'codex' && args.agent === 'codex' && visible && availability === 'available'
  useEffect(() => {
    if (listVoices) {
      noteCodexVoiceSource({
        target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
        sessionId
      })
    }
  }, [listVoices, sessionId, environmentId])

  // Dictation started from anywhere (its shortcut included) takes the microphone from the call.
  useEffect(() => {
    if (dictating) {
      callRef.current?.stop()
    }
  }, [dictating])

  // Switching chats, runtimes, engines, hiding the chat, or unmounting ends the call.
  useEffect(() => {
    if (!visible) {
      callRef.current?.stop()
    }
    return () => {
      callRef.current?.stop()
      callRef.current = null
      if (callOwnerRef.current) {
        releaseActiveVoiceCall(callOwnerRef.current)
        callOwnerRef.current = null
      }
      setCall(null)
    }
  }, [sessionId, environmentId, engine, visible])

  const setMuted = useCallback((muted: boolean) => callRef.current?.setMuted(muted), [])
  const dismiss = useCallback(() => {
    if (callRef.current?.current.phase === 'ended') {
      callRef.current = null
      setCall(null)
    }
  }, [])

  const control = useMemo(
    () => ({ engine, availability, dictating, call, start, stop, setMuted, dismiss }),
    [engine, availability, dictating, call, start, stop, setMuted, dismiss]
  )
  return engine === 'gemini-live' || args.agent === 'codex' ? control : null
}
