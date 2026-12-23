import { hasLiveAudio } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { randomV4Uuid } from '../../../platform/random-v4-uuid'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { createMobileLiveVoiceCall, type MobileVoicePreviewView } from './mobile-live-voice-call'
import {
  liveVoiceCall as call,
  readLiveVoice,
  showLiveVoice,
  subscribeLiveVoice
} from './mobile-live-voice-store'
import { useMobileLiveVoiceBridge } from './use-mobile-live-voice-bridge'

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
  const snapshot = useSyncExternalStore(subscribeLiveVoice, readLiveVoice)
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
    // An ended call's message stays with the chat that showed it; a running call comes along.
    if (!call.current) {
      showLiveVoice()
    }
  }, [scopeKey, sessionId])

  const active = hasLiveAudio(snapshot.state) || snapshot.state === 'pending'
  const canStart = !active && connection === 'connected' && !dictating

  if (!bridge || !client || !(active || (sessionId && supported))) {
    return null
  }

  return {
    ...snapshot,
    active,
    canStart,
    start() {
      if (!canStart || !sessionId || call.current) {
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
          showLiveVoice(next)
        }
      })
      call.current.start()
    },
    stop: () => call.current?.stop(),
    dismiss: () => showLiveVoice(),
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
