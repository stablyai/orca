import { useContext, useEffect, useState } from 'react'
import { Image, Pressable, StyleSheet, Text } from 'react-native'
import { BoundedMap } from '../../../../../src/shared/collections/bounded-map'
import { ImageFadeIn } from '../../motion/ImageFadeIn'
import { MobileImageViewer } from '../../../files/media/presentation/MobileImageViewer'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { MarkdownTableContext } from './MobileMarkdownEdgeFadeScroll'
import { stylesSheet } from '../mobile-markdown-styles'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'

type Size = { width: number; height: number }

// A remounted image starts at its own shape, so the text under it doesn't jump again.
const knownSizes = new BoundedMap<string, Size>({ maxEntries: 256 })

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
  const [size, setSize] = useState<Size | 'failed' | null>(() => knownSizes.get(uri) ?? null)
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  useEffect(() => {
    let live = true
    Image.getSize(
      uri,
      (width, height) => {
        knownSizes.set(uri, { width, height })
        if (live) {
          setSize({ width, height })
        }
      },
      () => live && setSize('failed')
    )
    return () => {
      live = false
    }
  }, [uri])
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
        <ImageFadeIn uri={uri} aspectRatio={size ? size.width / size.height : undefined} />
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
