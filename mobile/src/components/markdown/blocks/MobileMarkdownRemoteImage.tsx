import { useContext, useState } from 'react'
import { Pressable, StyleSheet, Text, type ImageLoadEvent } from 'react-native'
import { ImageFadeIn } from '../../motion/ImageFadeIn'
import { MobileImageViewer } from '../../../files/media/presentation/MobileImageViewer'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { MarkdownTableContext } from './MobileMarkdownEdgeFadeScroll'
import { stylesSheet } from '../mobile-markdown-styles'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'

type Size = { width: number; height: number }

const REMOTE_IMAGE_SIZE_CACHE_LIMIT = 256
const remoteImageSizeCache = new Map<string, Size>()

function readCachedRemoteImageSize(uri: string): Size | null {
  return remoteImageSizeCache.get(uri) ?? null
}

function writeCachedRemoteImageSize(uri: string, size: Size): void {
  if (remoteImageSizeCache.has(uri)) {
    remoteImageSizeCache.delete(uri)
  } else if (remoteImageSizeCache.size >= REMOTE_IMAGE_SIZE_CACHE_LIMIT) {
    const oldest = remoteImageSizeCache.keys().next().value
    if (oldest !== undefined) {
      remoteImageSizeCache.delete(oldest)
    }
  }
  remoteImageSizeCache.set(uri, size)
}

function positiveSize(width: unknown, height: unknown): Size | null {
  return typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
    ? { width, height }
    : null
}

function readLoadedImageSize(event: ImageLoadEvent): Size | null {
  const nativeEvent: unknown = event.nativeEvent
  if (typeof nativeEvent !== 'object' || nativeEvent === null) {
    return null
  }
  if (
    'source' in nativeEvent &&
    typeof nativeEvent.source === 'object' &&
    nativeEvent.source !== null &&
    'width' in nativeEvent.source &&
    'height' in nativeEvent.source
  ) {
    const size = positiveSize(nativeEvent.source.width, nativeEvent.source.height)
    if (size) {
      return size
    }
  }
  if (
    'target' in nativeEvent &&
    typeof nativeEvent.target === 'object' &&
    nativeEvent.target !== null &&
    'naturalWidth' in nativeEvent.target &&
    'naturalHeight' in nativeEvent.target
  ) {
    return positiveSize(nativeEvent.target.naturalWidth, nativeEvent.target.naturalHeight)
  }
  return null
}

/** An https image in GitHub text (PR bodies, comments, Tasks), at its authored width or its own,
 *  never wider than the text. Table thumbnails zoom, failed images stay links. */
export function MobileMarkdownRemoteImage({
  uri,
  alt,
  width
}: {
  uri: string
  alt: string
  width?: number
}) {
  const inTable = useContext(MarkdownTableContext)
  const [expanded, setExpanded] = useState(false)
  const markdownStyles = useThemedStyles(stylesSheet)
  const cachedSize = readCachedRemoteImageSize(uri)
  const [resolved, setResolved] = useState<{ uri: string; size: Size | 'failed' } | null>(null)
  const size = resolved?.uri === uri ? resolved.size : cachedSize
  const onOpenLink = useContext(MarkdownLinkHandlerContext)

  const handleLoad = (event: ImageLoadEvent) => {
    const loadedSize = readLoadedImageSize(event)
    if (!loadedSize) {
      return
    }
    writeCachedRemoteImageSize(uri, loadedSize)
    setResolved((prev) => {
      const current = prev?.uri === uri ? prev.size : cachedSize
      if (
        current &&
        current !== 'failed' &&
        current.width === loadedSize.width &&
        current.height === loadedSize.height
      ) {
        return prev
      }
      return { uri, size: loadedSize }
    })
  }

  const handleError = () => {
    remoteImageSizeCache.delete(uri)
    setResolved({ uri, size: 'failed' })
  }

  if (size === 'failed') {
    return (
      <Text style={[markdownStyles.paragraph, markdownStyles.link]} onPress={() => onOpenLink(uri)}>
        {alt || uri}
      </Text>
    )
  }
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={alt || undefined}
        style={({ pressed }) => [
          styles.frame,
          { maxWidth: width ?? size?.width },
          pressed && pressedStyle
        ]}
        disabled={!size}
        onPress={() => (inTable ? setExpanded(true) : onOpenLink(uri))}
      >
        <ImageFadeIn
          uri={uri}
          aspectRatio={size ? size.width / size.height : undefined}
          skipFade={cachedSize !== null}
          onLoad={handleLoad}
          onError={handleError}
        />
      </Pressable>
      {expanded && (
        <MobileImageViewer uri={uri} label={alt || uri} onClose={() => setExpanded(false)} />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  frame: { width: '100%' }
})
