import { useContext, useEffect, useRef, useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { classifyRemoteChatImageUrl } from '../../../../src/shared/native-chat/media/remote-chat-image-url'
import { MarkdownTableContext } from '../../components/markdown/blocks/MobileMarkdownEdgeFadeScroll'
import { MobileMarkdownRemoteImageGate } from '../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { ImageFadeIn } from '../../components/motion/ImageFadeIn'
import { spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import type { MarkdownImageLayout } from '../../components/markdown/blocks/mobile-markdown-blocks'
import { MobileImageViewer } from '../media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
import { loadMarkdownPreviewImage } from './mobile-markdown-image-source'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** Holds a row image's place while it loads when its HTML gave no width. */
const INLINE_PLACEHOLDER_WIDTH = 64

type Props = {
  client: MobileFilePreviewRpcSender | null
  connected?: boolean
  requireRemoteImageApproval?: boolean
  worktreeId: string
  documentPath: string
  href: string
  alt: string
  /** The HTML's `width`; otherwise the image's own, never wider than the text. */
  width?: number
  layout?: MarkdownImageLayout
}

export function MobileMarkdownPreviewImage(props: Props) {
  const inTable = useContext(MarkdownTableContext)
  if ((!inTable && !props.requireRemoteImageApproval) || !/^https?:\/\//i.test(props.href)) {
    return <PreviewImage {...props} />
  }
  // The paired host fetches these bytes. A chat approval only covers loading on the phone.
  const remote = classifyRemoteChatImageUrl(props.href)
  return remote ? (
    <MobileMarkdownRemoteImageGate
      remote={remote}
      alt={props.alt}
      approvalScope="instance"
      renderLoaded={() => <PreviewImage {...props} href={remote.url} />}
    />
  ) : (
    <Text>{props.alt}</Text>
  )
}

function PreviewImage({
  client,
  connected = true,
  worktreeId,
  documentPath,
  href,
  alt,
  width,
  layout
}: Props) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [load, setLoad] = useState<{ uri?: string; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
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
    // Skip image RPCs (remote images come through the host too) while disconnected so they do not
    // park and duplicate on reconnect.
    if (!connectedRef.current) {
      return
    }
    let cancelled = false
    void loadMarkdownPreviewImage(clientRef.current, worktreeId, documentPath, href).then(
      (uri) => {
        if (!cancelled) {
          setLoad({ uri })
          Image.getSize(
            uri,
            (naturalWidth, naturalHeight) => {
              if (!cancelled && naturalWidth > 0 && naturalHeight > 0) {
                setSize({ width: naturalWidth, height: naturalHeight })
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

  const inline = layout?.inline === true
  const onOpenLink = layout?.onPress
  const label = alt || t('files.markdownPreviewImage.imageLabel', 'Markdown image')
  const drawnWidth = width ?? size?.width
  const retry = (): void => {
    setLoad({})
    setAttempt((value) => value + 1)
  }
  if (inline && load.error) {
    // A badge that can't load reads as its alt text, as GitHub shows it; a tap opens its link or retries.
    return (
      <Text
        style={[styles.caption, onOpenLink && styles.link]}
        onPress={onOpenLink ?? retry}
        accessibilityRole={onOpenLink ? 'link' : 'button'}
        accessibilityHint={onOpenLink ? undefined : t('common.retry', 'Retry')}
      >
        {label}
      </Text>
    )
  }
  return (
    <View
      style={[
        styles.frame,
        inline
          ? { width: drawnWidth ?? INLINE_PLACEHOLDER_WIDTH, maxWidth: '100%' }
          : { width: '100%', maxWidth: load.error ? undefined : drawnWidth },
        layout?.centered && styles.centered
      ]}
    >
      {load.error ? (
        <MobileLoadErrorState error={load.error} onRetry={retry} />
      ) : (
        <Pressable
          style={({ pressed }) => pressed && pressedStyle}
          disabled={!load.uri}
          onPress={onOpenLink ?? (() => setExpanded(true))}
          accessibilityRole={onOpenLink ? 'link' : 'button'}
          accessibilityLabel={
            onOpenLink
              ? label
              : alt
                ? t('files.markdownPreviewImage.expandImage', 'Expand {{alt}}', { alt })
                : t('files.markdownPreviewImage.expandFallback', 'Expand image')
          }
        >
          <ImageFadeIn
            uri={load.uri}
            aspectRatio={size ? size.width / size.height : undefined}
            accessibilityLabel={label}
            onError={() =>
              setLoad({
                error: translate('files.markdownPreviewImage.loadFailed', 'Unable to load image')
              })
            }
          />
        </Pressable>
      )}
      {alt && !inline ? (
        <Text
          style={[styles.caption, load.error && onOpenLink && styles.link]}
          onPress={load.error ? onOpenLink : undefined}
        >
          {alt}
        </Text>
      ) : null}
      {expanded && load.uri ? (
        <MobileImageViewer
          uri={load.uri}
          label={label}
          actions={MobileImageViewerActions}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: { gap: spacing.xs },
  centered: { alignSelf: 'center' },
  caption: { color: colors.textSecondary, fontSize: typography.metaSize },
  link: { textDecorationLine: 'underline', textDecorationColor: colors.textMuted }
}))
