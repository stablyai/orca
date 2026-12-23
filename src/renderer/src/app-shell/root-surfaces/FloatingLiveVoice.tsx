import { lazy, Suspense } from 'react'

const LiveVoiceCallChip = lazy(() =>
  import('../../components/native-chat/live-voice/LiveVoiceCallChip').then((module) => ({
    default: module.LiveVoiceCallChip
  }))
)

/** Keeps End on screen in windows without a status bar. */
export function FloatingLiveVoice(): React.JSX.Element {
  return (
    <Suspense fallback={null}>
      <LiveVoiceCallChip floating />
    </Suspense>
  )
}
