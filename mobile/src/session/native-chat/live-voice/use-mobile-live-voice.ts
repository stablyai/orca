import { hasLiveAudio } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createMobileLiveVoiceCall,
  type MobileLiveVoiceSnapshot,
  type MobileVoicePreviewView
} from './mobile-live-voice-call'
import { useMobileLiveVoiceBridge } from './use-mobile-live-voice-bridge'

const IDLE: MobileLiveVoiceSnapshot = { state: 'idle', transcripts: [], speaker: false }

export function useMobileLiveVoice({
  client,
  sessionId,
  scopeKey,
  connection,
  dictating
}: {
  client: RpcClient | null
  sessionId: string | null
  scopeKey: string
  connection: ConnectionState
  dictating: boolean
}) {
  const bridge = useMobileLiveVoiceBridge()
  const [supported, setSupported] = useState(false)
  const [view, setView] = useState<{ scopeKey: string; snapshot: MobileLiveVoiceSnapshot }>()
  const call = useRef<ReturnType<typeof createMobileLiveVoiceCall> | null>(null)
  const eligible = client !== null && sessionId !== null
  useEffect(() => {
    if (!bridge || !eligible) {
      return
    }
    let current = true
    void bridge({ action: 'support' }).then(
      ({ state }) => {
        if (current) {
          setSupported(state === 'idle')
        }
      },
      () => {
        if (current) {
          setSupported(false)
        }
      }
    )
    return () => {
      current = false
    }
  }, [bridge, eligible])

  useLayoutEffect(() => {
    setView(undefined)
    return () => {
      call.current?.dispose()
      call.current = null
    }
  }, [bridge, client, scopeKey, sessionId])

  if (!bridge || !client || !sessionId || !supported) {
    return null
  }
  const snapshot = view?.scopeKey === scopeKey ? view.snapshot : IDLE
  const active = hasLiveAudio(snapshot.state) || snapshot.state === 'pending'
  const canStart = !active && connection === 'connected' && !dictating

  return {
    ...snapshot,
    active,
    canStart,
    start() {
      if (!canStart || call.current) {
        return
      }
      call.current = createMobileLiveVoiceCall({
        client,
        sessionId,
        callId: randomV4Uuid(),
        bridge,
        onSnapshot(next) {
          if (!hasLiveAudio(next.state) && next.state !== 'pending') {
            call.current = null
          }
          setView({ scopeKey, snapshot: next })
        }
      })
      call.current.start()
    },
    stop: () => call.current?.stop(),
    dismiss: () => setView(undefined),
    captureFrame: () => call.current?.captureFrame(),
    cameraSettings: () => call.current?.cameraSettings(),
    shareFrame: (jpeg: string) => call.current?.shareFrame(jpeg),
    openPreview: (view: MobileVoicePreviewView) => call.current?.openPreview(view),
    closePreview: () => call.current?.closePreview(),
    cancelTask: (id: string) => call.current?.cancelTask(id),
    cancelFrame: () => call.current?.cancelFrame(),
    toggleSpeaker: () => call.current?.toggleSpeaker()
  }
}

export type MobileLiveVoice = NonNullable<ReturnType<typeof useMobileLiveVoice>>
