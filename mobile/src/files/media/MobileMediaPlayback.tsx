import { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'

export type MobileMediaPlaybackProps = { uri: string; mimeType: string; title: string }

export function MobileMediaPlayback({ uri, mimeType, title }: MobileMediaPlaybackProps) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const mediaRef = useRef<HTMLMediaElement>(null)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const blockedMedia = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective === 'media-src') {
        setFailure('Update Orca Mobile to play media in this workspace')
      }
    }
    document.addEventListener('securitypolicyviolation', blockedMedia)
    const media = mediaRef.current
    if (media && media.getAttribute('src') !== uri) {
      media.src = uri
    }
    return () => {
      document.removeEventListener('securitypolicyviolation', blockedMedia)
      if (media) {
        media.pause()
        media.removeAttribute('src')
        media.load()
      }
    }
  }, [uri])
  if (failure) {
    return (
      <View style={styles.state}>
        <Text style={styles.errorText}>{failure}</Text>
      </View>
    )
  }
  const props = {
    src: uri,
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
          'Unable to play this media file. Its codec may not be supported on this device.'
      )
  }
  return (
    <View style={styles.state}>
      {mimeType.startsWith('audio/') ? (
        <audio {...props} style={{ width: '100%' }} />
      ) : (
        <video {...props} playsInline style={{ width: '100%', maxHeight: '100%' }} />
      )}
    </View>
  )
}
