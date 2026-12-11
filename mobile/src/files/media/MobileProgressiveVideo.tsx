import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteShown } from '../../navigation/route-shown'
import { useThemedStyles } from '../../theme/themed-styles'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { streamMobileVideo } from './mobile-progressive-video'
import type { MobileVideoSource } from './mobile-video-source'

export function MobileProgressiveVideo({
  title,
  open,
  onFallback
}: {
  title: string
  open: (signal: AbortSignal) => Promise<MobileVideoSource>
  onFallback: () => void
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  const shown = useRouteShown()
  const video = useRef<HTMLVideoElement>(null)
  const resume = useRef<{ time: number; playing: boolean } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    const element = video.current
    if (!element || !shown) {
      return
    }
    const controller = new AbortController()
    const previous = resume.current
    let started = false
    const stop = () => {
      if (started && !controller.signal.aborted) {
        resume.current = { time: element.currentTime, playing: !element.paused && !element.ended }
      }
      controller.abort()
    }
    const fail = (error: unknown) => {
      if (!controller.signal.aborted) {
        stop()
        if (started) {
          setFailure(error instanceof Error ? error.message : '')
        } else {
          onFallback()
        }
      }
    }
    element.addEventListener(
      'loadeddata',
      () => {
        started = true
        resume.current = null
        if (previous?.playing) {
          void element.play().catch(() => {
            // Autoplay policy can require another tap after reopening.
          })
        }
      },
      { signal: controller.signal, once: true }
    )
    element.addEventListener('error', () => fail(element.error), { signal: controller.signal })
    void streamMobileVideo(element, open, controller.signal, fail, previous?.time).catch(fail)
    return stop
  }, [open, onFallback, failure, shown])
  if (failure !== null) {
    return (
      <MobileLoadErrorState
        error={failure || t('files.fileMediaPreview.loadFailed', 'Unable to load media')}
        onRetry={() => setFailure(null)}
      />
    )
  }
  return (
    <View style={styles.videoStage}>
      <video
        ref={video}
        aria-label={title}
        controls
        controlsList="nodownload"
        playsInline
        preload="auto"
        style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
      />
    </View>
  )
}
