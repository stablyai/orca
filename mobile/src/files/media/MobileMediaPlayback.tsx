import { useEffect, useRef, useState } from 'react'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'

export type MobileMediaPlaybackProps = { uri: string; mimeType: string; title: string }

export function MobileMediaPlayback({ uri, mimeType, title }: MobileMediaPlaybackProps) {
  const mediaRef = useRef<HTMLMediaElement>(null)
  const [failure, setFailure] = useState('')
  const isAudio = mimeType.startsWith('audio/')
  // A 1ms media fragment nudges mobile WebViews to paint the first video frame before Play is tapped.
  const playbackSrc = !isAudio && uri.startsWith('blob:') ? `${uri}#t=0.001` : uri
  useEffect(() => {
    const blockedMedia = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective === 'media-src') {
        setFailure(
          translate(
            'files.fileMediaPreview.updateRequired',
            'Update Orca Mobile to play media in this workspace'
          )
        )
      }
    }
    document.addEventListener('securitypolicyviolation', blockedMedia)
    const media = mediaRef.current
    if (media && media.getAttribute('src') !== playbackSrc) {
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
  }, [playbackSrc])
  if (failure) {
    return <MobileLoadErrorState error={failure} />
  }
  const props = {
    src: playbackSrc,
    controls: true,
    // The shell drops WebView downloads, so Chromium's Download menu item would do nothing.
    controlsList: 'nodownload',
    preload: 'metadata',
    'aria-label': title,
    ref: (element: HTMLMediaElement | null): void => {
      mediaRef.current = element
    },
    onError: (): void =>
      setFailure(
        (current) =>
          current ||
          translate(
            'files.fileMediaPreview.unsupportedCodec',
            'Unable to play this media file. Its codec may not be supported on this device.'
          )
      )
  }
  if (isAudio) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-6">
        {title ? (
          <Text weight="medium" numberOfLines={2} className="text-center">
            {title}
          </Text>
        ) : null}
        <audio {...props} style={{ width: '100%' }} />
      </View>
    )
  }
  return (
    <View className="flex-1 items-center justify-center bg-background">
      <video
        {...props}
        playsInline
        style={{ width: '100%', maxHeight: '100%', objectFit: 'contain' }}
      />
    </View>
  )
}
