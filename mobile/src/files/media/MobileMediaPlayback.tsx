import { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import type { MobileProgressiveMediaStream } from './mobile-progressive-media-source'

export type MobileMediaPlaybackProps = {
  uri?: string
  stream?: MobileProgressiveMediaStream
  mimeType: string
  title: string
  onStreamFallback?: () => void
  onRetry?: () => void
}

export function MobileMediaPlayback({
  uri,
  stream,
  mimeType,
  title,
  onStreamFallback,
  onRetry
}: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const mediaRef = useRef<HTMLMediaElement>(null)
  const detachRef = useRef<(() => void) | null>(null)
  const fallbackRef = useRef(onStreamFallback)
  useEffect(() => {
    fallbackRef.current = onStreamFallback
  }, [onStreamFallback])
  const [failure, setFailure] = useState('')
  const isAudio = mimeType.startsWith('audio/')
  // A 1ms media fragment nudges mobile WebViews to paint the first video frame before Play is tapped.
  const playbackSrc =
    !stream && uri ? (!isAudio && uri.startsWith('blob:') ? `${uri}#t=0.001` : uri) : ''
  useEffect(() => {
    const failWith = (message: string): void => {
      detachRef.current?.()
      detachRef.current = null
      setFailure((current) => current || message)
    }
    const blockedMedia = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective === 'media-src') {
        failWith(
          translate(
            'files.fileMediaPreview.updateRequired',
            'Update Orca Mobile to play media in this workspace'
          )
        )
      }
    }
    document.addEventListener('securitypolicyviolation', blockedMedia)
    const media = mediaRef.current
    if (stream && media) {
      const detach = stream.attach(media, {
        onFallback: () => {
          detachRef.current = null
          fallbackRef.current?.()
        },
        onError: (error) =>
          failWith(
            error instanceof Error && error.message
              ? error.message
              : translate(
                  'files.fileMediaPreview.unsupportedCodec',
                  'Unable to play this media file. Its codec may not be supported on this device.'
                )
          )
      })
      detachRef.current = detach
      return () => {
        document.removeEventListener('securitypolicyviolation', blockedMedia)
        detachRef.current = null
        detach()
      }
    }
    if (media && playbackSrc && media.getAttribute('src') !== playbackSrc) {
      media.src = playbackSrc
    }
    return () => {
      document.removeEventListener('securitypolicyviolation', blockedMedia)
      if (media) {
        media.pause()
        media.removeAttribute('src')
        media.load()
      }
    }
  }, [playbackSrc, stream])
  if (failure) {
    return <MobileLoadErrorState error={failure} onRetry={onRetry} />
  }
  const props = {
    ...(playbackSrc ? { src: playbackSrc } : {}),
    controls: true,
    // The shell drops WebView downloads, so Chromium's Download menu item would do nothing.
    controlsList: 'nodownload',
    preload: 'metadata',
    'aria-label': title,
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    onError: (): void => {
      if (stream && mediaRef.current && mediaRef.current.readyState < 2 && fallbackRef.current) {
        detachRef.current?.()
        detachRef.current = null
        fallbackRef.current()
        return
      }
      detachRef.current?.()
      detachRef.current = null
      setFailure(
        (current) =>
          current ||
          translate(
            'files.fileMediaPreview.unsupportedCodec',
            'Unable to play this media file. Its codec may not be supported on this device.'
          )
      )
    }
  }
  if (isAudio) {
    return (
      <View style={styles.audioStage}>
        {title ? (
          <Text style={styles.audioTitle} numberOfLines={2}>
            {title}
          </Text>
        ) : null}
        <audio {...props} style={{ width: '100%' }} />
      </View>
    )
  }
  return (
    <View style={styles.videoStage}>
      <video
        {...props}
        playsInline
        style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
      />
    </View>
  )
}
