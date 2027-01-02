import { useContext, useEffect, useState } from 'react'
import { Image, Pressable, StyleSheet, Text } from 'react-native'
import { BoundedMap } from '#shared/collections/bounded-map'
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
  const [expanded, setExpanded] = useState<string | null>(null)
  const markdownStyles = useThemedStyles(stylesSheet)
  const [size, setSize] = useState<Size | 'failed' | null>(() => knownSizes.get(href) ?? null)
  const [refusedUri, setRefusedUri] = useState<string | null>(null)
  // Each re-read signs the picture again; keep the address it loaded from until that is refused.
  const [signedUri, setSignedUri] = useState(uri)
  if (signedUri !== uri && (signedUri === href || signedUri === refusedUri)) {
    setSignedUri(uri)
  }
  const source = refusedUri === signedUri ? href : signedUri
  // The held address may have expired since it loaded, so a zoom starts from the newest one.
  const zoomSource = uri === href || uri === refusedUri ? source : uri
  const onOpenLink = useContext(MarkdownLinkHandlerContext)
  useEffect(() => {
    let live = true
    Image.getSize(
      source,
      (width, height) => {
        knownSizes.set(href, { width, height })
        if (live) {
          setSize({ width, height })
        }
      },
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
        onPress={() => (inTable ? setExpanded(zoomSource) : onOpenLink(href))}
      >
        <ImageFadeIn
          uri={source}
          aspectRatio={size ? size.width / size.height : undefined}
          onError={() => source !== href && setRefusedUri(source)}
        />
      </Pressable>
      {expanded && (
        <MobileImageViewer uri={expanded} label={alt || href} onClose={() => setExpanded(null)} />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  frame: { width: '100%' }
})
