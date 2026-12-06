import { Fragment, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react-native'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel,
  type MarkdownCarouselImage
} from '../../../../../src/shared/markdown/markdown-carousel'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { IconButton } from '../../../ui/components/IconButton'

export function renderMobileMarkdownCarouselCode(
  language: string | null | undefined,
  source: string,
  key: number,
  renderImage?: (href: string, alt: string, width?: number) => ReactNode
): ReactNode | null {
  if (!renderImage || !isMarkdownCarouselLanguage(language)) {
    return null
  }
  const images = parseMarkdownImageCarousel(source)
  if (!images || images.some((image) => renderImage(image.src, image.alt) == null)) {
    return null
  }
  return <MobileMarkdownImageCarousel key={key} images={images} renderImage={renderImage} />
}

function MobileMarkdownImageCarousel({
  images,
  renderImage
}: {
  images: [MarkdownCarouselImage, ...MarkdownCarouselImage[]]
  renderImage: (href: string, alt: string, width?: number) => ReactNode
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [index, setIndex] = useState(0)
  const active = Math.min(index, images.length - 1)
  const image = images[active] ?? images[0]
  const caption = image.title?.trim() || ''
  const step = (delta: number): void => setIndex((active + delta + images.length) % images.length)

  return (
    <View
      className="gap-1 rounded-md border border-separator p-2"
      accessibilityLabel={t('components.markdownCarousel.label', 'Image carousel')}
    >
      <View className="w-full">
        <Fragment key={`${active}:${image.src}`}>{renderImage(image.src, image.alt)}</Fragment>
      </View>
      {caption ? (
        <Text variant="caption" tone="muted" className="text-center" numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {images.length > 1 ? (
        <View className="flex-row items-center justify-center gap-3">
          <IconButton
            icon={ChevronLeft}
            accessibilityLabel={t('components.markdownCarousel.previous', 'Previous image')}
            onPress={() => step(-1)}
          />
          <Text variant="caption" tone="muted" style={TABULAR}>
            {active + 1} / {images.length}
          </Text>
          <IconButton
            icon={ChevronRight}
            accessibilityLabel={t('components.markdownCarousel.next', 'Next image')}
            onPress={() => step(1)}
          />
        </View>
      ) : null}
    </View>
  )
}

const TABULAR = { fontVariant: ['tabular-nums'] } as const
