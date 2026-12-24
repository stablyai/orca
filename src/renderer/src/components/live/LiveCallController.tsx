import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAudioCapture } from '../dictation/use-audio-capture'
import { publishDictationMeter } from '../dictation/dictation-meter-store'
import { LiveCallSession } from './live-call-session'
import { setLiveCallControls } from './live-call-store'
import { LiveCallPill } from './LiveCallPill'

/** Whether this window offers Call: the experimental switch, on a desktop whose speech host is its own. */
export function useLiveCallEnabled(): boolean {
  const enabled = useAppStoreKey('settings', (settings) => settings?.experimentalLiveCall === true)
  return enabled && !isPairedWebClientWindow()
}

/** Mounts nothing while Call is switched off. */
export function LiveCallHost(): React.JSX.Element | null {
  return useLiveCallEnabled() ? <LiveCallController /> : null
}

function LiveCallController(): React.JSX.Element {
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  const dictationState = useAppStoreKey('dictationState')
  const { start, stop, flushBufferedAudio } = useAudioCapture(publishDictationMeter)
  const [session] = useState(
    () =>
      // Read when a call starts or changes model, so the session always sees the saved voice settings.
      new LiveCallSession(
        { start, stop, flushBufferedAudio },
        () => useAppStore.getState().settings?.voice
      )
  )

  useEffect(() => {
    setLiveCallControls(session)
    const { speech } = window.api
    const cleanups = [
      speech.onPartialTranscript((data) => session.partial(data.sessionId, data.text)),
      speech.onFinalTranscript((data) => session.final(data.sessionId, data.text)),
      speech.onSpeechPending((data) => session.pending(data.sessionId, data.pending)),
      speech.onStopped((data) => session.sessionStopped(data.sessionId)),
      speech.onError((data) => session.sessionFailed(data.sessionId, data.error))
    ]
    return () => {
      setLiveCallControls(null)
      // Why after: a cloud model posts its text only once the call has stopped, and it must still be kept.
      void session.end().finally(() => cleanups.forEach((cleanup) => cleanup()))
    }
  }, [session])

  const modelId = voice?.sttModel
  useEffect(() => session.modelChanged(modelId), [session, modelId])

  // Only one of them holds the microphone: a dictation that starts ends the call.
  useEffect(() => {
    if (dictationState === 'starting') {
      void session.end()
    }
  }, [session, dictationState])

  return <LiveCallPill />
}
