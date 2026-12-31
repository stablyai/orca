import { useEffect, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

/** Ticks once a second while `running`; paused while the window is hidden to avoid unseen rerenders. */
export function useWorktreeCreationClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) {
      return
    }
    return installWindowVisibilityInterval({ run: () => setNow(Date.now()), intervalMs: 1000 })
  }, [running])
  return now
}

export function formatElapsedTime(elapsedMs: number, t: Translate): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes === 0) {
    return t('components.native-chat.duration.seconds', '{{seconds}}s', { seconds })
  }
  // Padded, unlike formatNativeChatDuration, so the text beside the ticking clock stays put.
  return t('components.native-chat.duration.minutesSeconds', '{{minutes}}m {{seconds}}s', {
    minutes,
    seconds: seconds.toString().padStart(2, '0')
  })
}
