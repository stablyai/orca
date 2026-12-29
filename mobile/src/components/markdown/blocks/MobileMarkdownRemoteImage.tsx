import { useContext, useEffect, useState } from 'react'
import { Image, Pressable, StyleSheet, Text } from 'react-native'
import { ImageFadeIn } from '../../motion/ImageFadeIn'
import { MobileImageViewer } from '../../../files/media/presentation/MobileImageViewer'
import { MarkdownLinkHandlerContext } from '../links/markdown-link-handler'
import { MarkdownTableContext } from './MobileMarkdownEdgeFadeScroll'
import { stylesSheet } from '../mobile-markdown-styles'
import { pressedStyle } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'

type Size = { width: number; height: number }

/** An https image in GitHub text (PR bodies, comments, Tasks), at its authored width or its own,
 *  never wider than the text. Table thumbnails zoom, failed images stay links. */
export function MobileMarkdownRemoteImage({
  uri,
  href = uri,
  alt,
  width
}: {
  uri: string
  /** What a tap opens, when `uri` is a signed address that soon expires. */
  href?: string
  alt: string
  width?: number
}) {
  const inTable = useContext(MarkdownTableContext)
  const [expanded, setExpanded] = useState(false)
  const markdownStyles = useThemedStyles(stylesSheet)
  const [size, setSize] = useState<Size | 'failed' | null>(null)
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  useEffect(() => {
    let live = true
    Image.getSize(
      uri,
      (naturalWidth, naturalHeight) =>
        live && setSize({ width: naturalWidth, height: naturalHeight }),
      () => live && setSize('failed')
    )
    return () => {
      live = false
    }
  }, [uri])
  if (size === 'failed') {
    return (
      <Text
        style={[markdownStyles.paragraph, markdownStyles.link]}
        onPress={() => onOpenLink(href)}
      >
        {alt || href}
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
        onPress={() => (inTable ? setExpanded(true) : onOpenLink(href))}
      >
        <ImageFadeIn uri={uri} aspectRatio={size ? size.width / size.height : undefined} />
      </Pressable>
      {expanded && (
        <MobileImageViewer uri={uri} label={alt || href} onClose={() => setExpanded(false)} />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  frame: { width: '100%' }
})
