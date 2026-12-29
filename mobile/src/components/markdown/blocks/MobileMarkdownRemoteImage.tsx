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
  /** What a tap opens, and what loads once a signed `uri` has expired. */
  href?: string
  alt: string
  width?: number
}) {
  const inTable = useContext(MarkdownTableContext)
  const [expanded, setExpanded] = useState(false)
  const markdownStyles = useThemedStyles(stylesSheet)
  const [size, setSize] = useState<Size | 'failed' | null>(null)
  const [refusedUri, setRefusedUri] = useState<string | null>(null)
  const source = refusedUri === uri ? href : uri
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  useEffect(() => {
    let live = true
    Image.getSize(
      source,
      (naturalWidth, naturalHeight) =>
        live && setSize({ width: naturalWidth, height: naturalHeight }),
      () => live && (source === href ? setSize('failed') : setRefusedUri(source))
    )
    return () => {
      live = false
    }
  }, [source, href])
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
        <ImageFadeIn uri={source} aspectRatio={size ? size.width / size.height : undefined} />
      </Pressable>
      {expanded && (
        <MobileImageViewer uri={source} label={alt || href} onClose={() => setExpanded(false)} />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  frame: { width: '100%' }
})
