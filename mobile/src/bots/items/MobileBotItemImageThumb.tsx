// Compact rounded thumbnail for the first image on a Needs-you ask (chat card or list row).
// Skips host reads and drops retained base64 URIs while hidden or offscreen.
import { useMemo, useState } from 'react'
import { Image, Platform, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { Image as ImageIcon } from 'lucide-react-native'
import type { BotItemCommentImage } from '../../../../src/shared/bots/items/bot-items'
import type { MobileNativeChatImageSource } from '../../session/native-chat/visual/mobile-native-chat-image-preview'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  useBotItemCommentHostImages,
  useWebCommentImageGridVisible
} from './use-bot-item-comment-images'

const EMPTY_PATHS: readonly string[] = []

export function MobileBotItemImageThumb({
  images,
  source,
  size,
  wide = false,
  visible = true
}: {
  images: readonly BotItemCommentImage[]
  source: MobileNativeChatImageSource | null
  size: number
  /** The whole picture, as wide as its card and `size` tall. */
  wide?: boolean
  /** False while offscreen: skips host reads and drops retained base64 URIs until visible again. */
  visible?: boolean
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [node, setNode] = useState<HostInstance | null>(null)
  const webVisible = useWebCommentImageGridVisible(node)
  const first = images[0]
  const firstPath = first?.path ?? null
  const shown = visible && webVisible && firstPath !== null
  const retainedPaths = useMemo(
    () => (shown && firstPath ? [firstPath] : EMPTY_PATHS),
    [shown, firstPath]
  )
  const uris = useBotItemCommentHostImages(source, retainedPaths, EMPTY_PATHS, null)
  if (!firstPath) {
    return null
  }
  const uri = uris[firstPath]
  const extra = images.length - 1
  return (
    <View
      ref={Platform.OS === 'web' ? setNode : undefined}
      testID="bot-item-ask-thumb"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.frame, wide ? styles.wide : { width: size }, { height: size }]}
    >
      {uri ? (
        <Image source={{ uri }} style={styles.image} resizeMode={wide ? 'contain' : 'cover'} />
      ) : (
        <View style={styles.placeholder}>
          <ImageIcon
            size={wide ? 28 : Math.round(size * 0.42)}
            color={colors.textMuted}
            strokeWidth={1.8}
          />
        </View>
      )}
      {extra > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{`+${extra}`}</Text>
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    borderRadius: radii.control,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised,
    flexShrink: 0
  },
  wide: {
    alignSelf: 'stretch',
    padding: spacing.md,
    borderWidth: 0,
    backgroundColor: colors.translucentFill
  },
  image: { width: '100%', height: '100%' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.control,
    backgroundColor: colors.bgPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    color: colors.textPrimary
  }
}))
