import { useContext, useEffect, useRef, useState } from 'react'
import { Image, Pressable, StyleSheet, Text, View } from 'react-native'
import { Image as ImageIcon, X } from 'lucide-react-native'
import { classifyRemoteChatImageUrl } from '#shared/native-chat/media/remote-chat-image-url'
import { MarkdownTableContext } from '../../components/markdown/blocks/MobileMarkdownEdgeFadeScroll'
import { MobileMarkdownRemoteImageGate } from '../../components/markdown/blocks/MobileMarkdownRemoteImageGate'
import { ImageFadeIn } from '../../components/motion/ImageFadeIn'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { RouteModal } from '../../navigation/route-modal'
import { radii, spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import type { MarkdownImageLayout } from '../../components/markdown/blocks/mobile-markdown-blocks'
import type { MobileFileMedia } from '../media/mobile-file-media'
import { MobileFileMediaPreview } from '../media/MobileFileMediaPreview'
import { MobileImageViewer } from '../media/presentation/MobileImageViewer'
import { MobileImageViewerActions } from '../../session/native-chat/visual/MobileImageViewerActions'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'
import { loadMarkdownPreviewImageSource } from './mobile-markdown-image-source'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** Holds a row image's place while it loads when its HTML gave no width. */
const INLINE_PLACEHOLDER_WIDTH = 64

type Props = {
  client: MobileFilePreviewRpcSender | null
  connected?: boolean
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
  if (!inTable || !/^https?:\/\//i.test(props.href)) {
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
  const colors = useMobileColors()
  const insets = useWindowSafeAreaInsets()
  const t = useMobileTranslation()
  const [load, setLoad] = useState<{ uri?: string; media?: MobileFileMedia; error?: string }>({})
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
  useRetryOnReadyResource(connected ? client : null, Boolean(load.uri || load.media), () => {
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
    void loadMarkdownPreviewImageSource(clientRef.current, worktreeId, documentPath, href).then(
      (result) => {
        if (cancelled) {
          return
        }
        if (result.kind === 'media') {
          setLoad({ media: result.media })
          return
        }
        setLoad({ uri: result.uri })
        Image.getSize(
          result.uri,
          (naturalWidth, naturalHeight) => {
            if (!cancelled && naturalWidth > 0 && naturalHeight > 0) {
              setSize({ width: naturalWidth, height: naturalHeight })
            }
          },
          () => {}
        )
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
  const mediaModal =
    expanded && load.media ? (
      <RouteModal visible onRequestClose={() => setExpanded(false)}>
        <View style={[styles.mediaModal, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.mediaModalHeader}>
            <Text numberOfLines={1} style={styles.mediaModalTitle}>
              {label}
            </Text>
            <Pressable
              onPress={() => setExpanded(false)}
              style={({ pressed }) => [styles.mediaModalClose, pressed && pressedStyle]}
              accessibilityRole="button"
              accessibilityLabel={t('common.close', 'Close')}
            >
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>
          <MobileFileMediaPreview
            media={load.media}
            client={client}
            connected={connected}
            title={label}
          />
        </View>
      </RouteModal>
    ) : null
  if (inline && (load.error || load.media)) {
    const openAction = load.media
      ? (onOpenLink ?? (() => setExpanded(true)))
      : (onOpenLink ?? retry)
    return (
      <>
        <Text
          style={[styles.caption, (onOpenLink || load.media) && styles.link]}
          onPress={openAction}
          accessibilityRole={onOpenLink ? 'link' : 'button'}
          accessibilityHint={
            onOpenLink
              ? undefined
              : load.media
                ? t('files.markdownPreviewImage.openImage', 'Open image')
                : t('common.retry', 'Retry')
          }
        >
          {label}
        </Text>
        {mediaModal}
      </>
    )
  }
  return (
    <View
      style={[
        styles.frame,
        inline
          ? { width: drawnWidth ?? INLINE_PLACEHOLDER_WIDTH, maxWidth: '100%' }
          : { width: '100%', maxWidth: load.error || load.media ? undefined : drawnWidth },
        layout?.centered && styles.centered
      ]}
    >
      {load.error ? (
        <MobileLoadErrorState error={load.error} onRetry={retry} />
      ) : load.media ? (
        <View style={styles.largeImageCard}>
          <ImageIcon size={18} color={colors.textSecondary} />
          <View style={styles.largeImageText}>
            <Text numberOfLines={1} style={styles.largeImageTitle}>
              {label}
            </Text>
            <Text style={styles.caption}>
              {t('files.markdownPreviewImage.tooLarge', 'Image is too large to preview inline')}
            </Text>
          </View>
          <Pressable
            onPress={() => setExpanded(true)}
            style={({ pressed }) => [styles.openImageButton, pressed && pressedStyle]}
            accessibilityRole="button"
            accessibilityLabel={t('files.markdownPreviewImage.openImage', 'Open image')}
          >
            <Text style={styles.openImageLabel}>
              {t('files.markdownPreviewImage.openImage', 'Open image')}
            </Text>
          </Pressable>
        </View>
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
      ) : (
        mediaModal
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: { gap: spacing.xs },
  centered: { alignSelf: 'center' },
  caption: { color: colors.textSecondary, fontSize: typography.metaSize },
  link: { textDecorationLine: 'underline', textDecorationColor: colors.textMuted },
  largeImageCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  largeImageText: { flex: 1, minWidth: 0, gap: 2 },
  largeImageTitle: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '500' },
  openImageButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  openImageLabel: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '500' },
  mediaModal: { flex: 1, backgroundColor: colors.bgBase },
  mediaModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  mediaModalTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  mediaModalClose: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  }
}))
