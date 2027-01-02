import { useEffect, useRef } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { AnnouncementImage } from './AnnouncementContent'

const mediaPath = (url: string): string => new URL(url).pathname

/** A short silent clip or a picture. Clips play only while their slide is showing. */
export function AnnouncementDemo({
  media,
  onError
}: {
  media: string
  onError: () => void
}): React.JSX.Element | null {
  const reducedMotion = usePrefersReducedMotion()
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const clip = video.current
    if (!clip) {
      return
    }
    const syncPlayback = (): void => {
      if (!getWindowParkVisible()) {
        clip.pause()
      } else if (!reducedMotion && clip.paused) {
        void clip.play().catch(() => {})
      }
    }
    const unsubscribe = subscribeWindowParkVisibility(syncPlayback)
    syncPlayback()
    return () => {
      unsubscribe()
      clip.pause()
    }
  }, [media, reducedMotion])
  if (/\.(mp4|webm)$/i.test(mediaPath(media))) {
    return (
      <video
        ref={video}
        src={media}
        muted
        loop
        playsInline
        preload={reducedMotion ? 'metadata' : 'auto'}
        controls={reducedMotion}
        onError={onError}
        className="size-full bg-foreground/8 object-cover"
      />
    )
  }
  return <AnnouncementImage src={media} onError={onError} className="size-full" />
}
