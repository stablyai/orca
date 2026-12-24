import { lazyWithRetry } from '../startup/lazy-with-retry'
import { LazyBackgroundService } from '../LazyBackgroundService'

const LiveVoiceCallChip = lazyWithRetry(() =>
  import('../../components/native-chat/live-voice/LiveVoiceCallChip').then((module) => ({
    default: module.LiveVoiceCallChip
  }))
)

/** Keeps End on screen in windows without a status bar. */
export function FloatingLiveVoice(): React.JSX.Element {
  return (
    <LazyBackgroundService boundaryId="overlay.live-voice">
      <LiveVoiceCallChip floating />
    </LazyBackgroundService>
  )
}
