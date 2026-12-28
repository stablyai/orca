import { View } from 'react-native'
import { classifyRemoteImageRefBlock } from '#shared/native-chat/media/remote-chat-image-url'
import type { NativeChatViewedImage } from '#shared/native-chat/tools/native-chat-tool-viewed-images'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { ImageAttachment } from './MobileNativeChatImageAttachment'

const SPACER_SLOTS = ['slot-1', 'slot-2'] as const

type KeyedImage = {
  key: string
  block: NativeChatViewedImage
}

function keyImageBlocks(blocks: readonly NativeChatViewedImage[]): KeyedImage[] {
  const counts = new Map<string, number>()
  return blocks.map((block) => {
    const base = block.path ?? block.url ?? 'image'
    const occurrence = (counts.get(base) ?? 0) + 1
    counts.set(base, occurrence)
    return { key: occurrence === 1 ? base : `${base}#${occurrence}`, block }
  })
}

/**
 * Arranges attached images in a user message bubble:
 * - 1 image (or any remote-gated URL): keeps the standard 4:3 preview stack.
 * - 2–4 images: 2-column square grid.
 * - 5+ images: 3-column square grid.
 * Every tile stays mounted so Orca's native fullscreen image viewer still registers all images.
 */
export function MobileNativeChatImageGrid({
  blocks,
  fontScale,
  onLongPress
}: {
  blocks: readonly NativeChatViewedImage[]
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  if (blocks.length === 0) {
    return null
  }
  const keyed = keyImageBlocks(blocks)
  if (blocks.length === 1 || blocks.some((block) => classifyRemoteImageRefBlock(block) !== null)) {
    return (
      <View style={styles.imageStack}>
        {keyed.map(({ key, block }) => (
          <ImageAttachment
            key={key}
            block={block}
            fontScale={fontScale}
            onLongPress={onLongPress}
          />
        ))}
      </View>
    )
  }

  const columns = blocks.length <= 4 ? 2 : 3
  const rows: { key: string; items: readonly KeyedImage[] }[] = []
  for (let start = 0; start < keyed.length; start += columns) {
    const items = keyed.slice(start, start + columns)
    rows.push({ key: items[0]?.key ?? `row-${start}`, items })
  }

  return (
    <View style={styles.imageGrid}>
      {rows.map((row) => {
        const spacers = SPACER_SLOTS.slice(0, columns - row.items.length)
        return (
          <View key={row.key} style={styles.imageGridRow}>
            {row.items.map(({ key, block }) => (
              <View key={key} style={styles.imageGridCell}>
                <ImageAttachment
                  block={block}
                  fontScale={fontScale}
                  onLongPress={onLongPress}
                  layout="grid"
                />
              </View>
            ))}
            {spacers.map((slot) => (
              <View
                key={`${row.key}:${slot}`}
                style={styles.imageGridCell}
                importantForAccessibility="no-hide-descendants"
              />
            ))}
          </View>
        )
      })}
    </View>
  )
}
