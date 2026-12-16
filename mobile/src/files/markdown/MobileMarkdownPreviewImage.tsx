import { useEffect, useRef, useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { ImageFadeIn } from '../../components/motion/ImageFadeIn'
import { spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import { MobileImageViewer } from '../media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
import { loadMarkdownPreviewImage } from './mobile-markdown-image-source'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type Props = {
  client: MobileFilePreviewRpcSender | null
  connected?: boolean
  worktreeId: string
  documentPath: string
  href: string
  alt: string
}

export function MobileMarkdownPreviewImage({
  client,
  connected = true,
  worktreeId,
  documentPath,
  href,
  alt
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [load, setLoad] = useState<{ uri?: string; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const [aspectRatio, setAspectRatio] = useState(16 / 9)
  const [expanded, setExpanded] = useState(false)
  const clientRef = useRef(client)
  const connectedRef = useRef(connected)
  useEffect(() => {
    clientRef.current = client
    connectedRef.current = connected
  })
  // The document stays across a reconnect, so an image the drop cut off reads again by itself.
  useRetryOnReadyResource(connected ? client : null, Boolean(load.uri), () => {
    setLoad({})
    setAttempt((value) => value + 1)
  })
  useEffect(() => {
    // Skip workspace image RPCs while disconnected so they do not park and duplicate on reconnect.
    if (!connectedRef.current && !/^https?:\/\//i.test(href)) {
      return
    }
    let cancelled = false
    void loadMarkdownPreviewImage(clientRef.current, worktreeId, documentPath, href).then(
      (uri) => {
        if (!cancelled) {
          setLoad({ uri })
          Image.getSize(
            uri,
            (width, height) => {
              if (!cancelled && width > 0 && height > 0) {
                setAspectRatio(width / height)
              }
            },
            () => {}
          )
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setLoad({
            error:
              error instanceof Error
                ? error.message
                : translate('files.markdownPreviewImage.loadFailed', 'Unable to load image')
          })
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [worktreeId, documentPath, href, attempt])

  return (
    <View style={styles.frame}>
      {load.error ? (
        <MobileLoadErrorState
          error={load.error}
          onRetry={() => {
            setLoad({})
            setAttempt((value) => value + 1)
          }}
        />
      ) : (
        <Pressable
          style={({ pressed }) => pressed && pressedStyle}
          disabled={!load.uri}
          onPress={() => setExpanded(true)}
          accessibilityRole="button"
          accessibilityLabel={
            alt
              ? t('files.markdownPreviewImage.expandImage', 'Expand {{alt}}', { alt })
              : t('files.markdownPreviewImage.expandFallback', 'Expand image')
          }
        >
          <ImageFadeIn
            uri={load.uri}
            aspectRatio={aspectRatio}
            accessibilityLabel={alt || t('files.markdownPreviewImage.imageLabel', 'Markdown image')}
            onError={() =>
              setLoad({
                error: translate('files.markdownPreviewImage.loadFailed', 'Unable to load image')
              })
            }
          />
        </Pressable>
      )}
      {alt ? <Text style={styles.caption}>{alt}</Text> : null}
      {expanded && load.uri ? (
        <MobileImageViewer
          uri={load.uri}
          label={alt || t('files.markdownPreviewImage.imageLabel', 'Markdown image')}
          actions={MobileImageViewerActions}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: { gap: spacing.xs },
  caption: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
