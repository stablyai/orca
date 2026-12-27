import { Fragment, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel,
  type MarkdownCarouselImage
} from '../../../../../src/shared/markdown/markdown-carousel'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

export function renderMobileMarkdownCarouselCode(
  language: string | null | undefined,
  source: string,
  key: number,
  textScale: number,
  renderImage?: (href: string, alt: string, width?: number) => ReactNode
): ReactNode | null {
  if (!renderImage || !isMarkdownCarouselLanguage(language)) {
    return null
  }
  const images = parseMarkdownImageCarousel(source)
  if (!images || images.some((image) => renderImage(image.src, image.alt) == null)) {
    return null
  }
  return <MobileMarkdownImageCarousel key={key} {...{ images, textScale, renderImage }} />
}

function MobileMarkdownImageCarousel({
  images,
  textScale,
  renderImage
}: {
  textScale: number
  images: [MarkdownCarouselImage, ...MarkdownCarouselImage[]]
  renderImage: (href: string, alt: string, width?: number) => ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [index, setIndex] = useState(0)
  const active = Math.min(index, images.length - 1)
  const image = images[active] ?? images[0]
  const caption = image.title?.trim() || ''
  const small = {
    fontSize: type.chatMeta.fontSize * textScale,
    lineHeight: type.chatMeta.lineHeight * textScale
  }
  const step = (delta: number): void => setIndex((active + delta + images.length) % images.length)

  return (
    <View
      style={styles.container}
      accessibilityLabel={t('components.markdownCarousel.label', 'Image carousel')}
    >
      <View style={styles.stage}>
        <Fragment key={`${active}:${image.src}`}>{renderImage(image.src, image.alt)}</Fragment>
      </View>
      {caption ? (
        <Text style={[styles.caption, small]} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {images.length > 1 ? (
        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('components.markdownCarousel.previous', 'Previous image')}
            hitSlop={8}
            style={({ pressed }) => [styles.navButton, pressed && pressedStyle]}
            onPress={() => step(-1)}
          >
            <ChevronLeft size={16} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.counter, small]}>
            {active + 1} / {images.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('components.markdownCarousel.next', 'Next image')}
            hitSlop={8}
            style={({ pressed }) => [styles.navButton, pressed && pressedStyle]}
            onPress={() => step(1)}
          >
            <ChevronRight size={16} color={colors.textPrimary} />
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.sm,
    gap: spacing.xs
  },
  stage: {
    width: '100%'
  },
  caption: {
    color: colors.textSecondary,
    textAlign: 'center'
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md
  },
  navButton: {
    width: 32,
    height: 32,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  counter: {
    color: colors.textSecondary,
    fontVariant: ['tabular-nums']
  }
}))
