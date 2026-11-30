import { useContext, useMemo } from 'react'
import { ScrollView } from 'react-native'
import {
  isImageRefBlock,
  type NativeChatBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { nativeChatImageThumbnailSize } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatImageThumbnail } from '../../visual/MobileNativeChatImageThumbnail'
import { mobileNativeChatImageReference } from '../../visual/mobile-native-chat-image-preview'
import { useMobileNativeChatHostImages } from '../../visual/use-mobile-native-chat-host-images'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatViewedImage
} from '../message-actions/mobile-native-chat-row-overlays'

export function MobileNativeChatUserImageAttachments({
  blocks,
  fontScale,
  onLongPress
}: {
  blocks: readonly NativeChatBlock[]
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const { openImage, imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const t = useMobileTranslation()
  const size = nativeChatImageThumbnailSize(fontScale)
  const fallbackLabel = t('chat.nativeChatProse.attachedImage', 'Attached image')
  const tiles = useMemo(() => {
    const occurrences = new Map<string, number>()
    return blocks.filter(isImageRefBlock).map((block) => {
      const label = block.alt ?? fallbackLabel
      const reference = mobileNativeChatImageReference(block.url, block.path, !!imageSource)
      const image = reference ? { ...reference, label } : null
      const identity = block.path ?? block.url ?? block.alt ?? ''
      const occurrence = (occurrences.get(identity) ?? 0) + 1
      occurrences.set(identity, occurrence)
      return { label, image, key: `${identity}:${occurrence}` }
    })
  }, [blocks, fallbackLabel, imageSource])
  const paths = useMemo(
    () => tiles.flatMap(({ image }) => (image && 'path' in image ? [image.path] : [])),
    [tiles]
  )
  const hostUris = useMobileNativeChatHostImages(imageSource, paths)
  const gallery = tiles.flatMap(({ image }) => (image ? [image] : []))
  const open = (selected: MobileNativeChatViewedImage) => {
    openImage?.({ images: gallery, index: gallery.indexOf(selected), hostUris })
  }
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      showsHorizontalScrollIndicator={false}
      style={{
        flexGrow: 0,
        maxWidth: '100%',
        width: (size + spacing.sm) * tiles.length - spacing.sm
      }}
      contentContainerStyle={{ gap: spacing.sm }}
    >
      {tiles.map(({ image, label, key }) => {
        const uri = image && ('uri' in image ? image.uri : hostUris?.get(image.path))
        return (
          <MobileNativeChatImageThumbnail
            key={key}
            uri={uri ?? undefined}
            label={label}
            size={size}
            onPress={openImage && image ? () => open(image) : undefined}
            onLongPress={onLongPress}
          />
        )
      })}
    </ScrollView>
  )
}
