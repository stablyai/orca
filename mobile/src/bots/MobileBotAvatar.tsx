import { StyleSheet } from 'react-native'
import { cn, Image, View } from '../ui/primitives'
import { Text, type TextVariant } from '../ui/components/Text'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import { useBotAvatarUpload } from './bot-avatar-uploads'
import { mobileBotMascotAsset, mobileBotMascotRimAsset } from './mobile-bot-mascot-assets'
import {
  mobileBotOutfitAsset,
  mobileBotOutfitReplacesPicture,
  OUTFIT_SHEET_COLUMNS,
  OUTFIT_SHEET_ROWS
} from './mobile-bot-outfit-assets'
import type { BotMascotId } from '../../../src/shared/bot-avatar'
import type { BotAvatarOutfit } from '../../../src/shared/bots/bot-avatar-outfit'
import {
  DEFAULT_BOT_AVATAR_COLOR,
  isDarkBotAvatarColor
} from '../../../src/shared/bots/bot-avatar-color'

/** A bot at the top of a page (create, identity, import, share), and beside rows: Paper's 56 and 40 avatars. */
export const BOT_HERO_FACE = 56
export const BOT_INLINE_FACE = 40

// Paper Avatar: a bot is a thing, so a rounded square whose radius steps with size (24/32 sm, 40 md,
// 56 lg); a size between Paper's steps takes the step below it.
function squareRadius(size: number): string {
  return size >= 56 ? 'rounded-lg' : size >= 40 ? 'rounded-md' : 'rounded-sm'
}

/** The same corner in points, for a ring drawn around a face. */
export function botAvatarRadius(size: number): number {
  return size >= 56 ? 16 : size >= 40 ? 10 : 6
}

function letterVariant(size: number): TextVariant {
  return size >= 56 ? 'title' : size >= 40 ? 'subhead' : size >= 32 ? 'footnote' : 'caption'
}

/** The bot's picture as the desktop sidebar draws it: a mascot, its upload, or its emoji or initial. */
export function MobileBotAvatar({
  avatar,
  size = 16
}: {
  avatar: MobileBotAvatarSource
  size?: number
}) {
  const upload = useBotAvatarUpload(
    avatar.kind === 'upload' ? avatar.botId : null,
    avatar.kind === 'upload' ? avatar.avatar : null
  )
  const radius = squareRadius(size)
  const frame = { width: size, height: size }
  const picture = (uri: string) => (
    <View className={cn('overflow-hidden bg-fill', radius)} style={frame}>
      <Image
        source={{ uri }}
        className="size-full"
        resizeMode="cover"
        accessibilityIgnoresInvertColors
      />
      <View
        pointerEvents="none"
        className={cn('absolute inset-0 border border-[#0000000F]', radius)}
      />
    </View>
  )
  if (avatar.kind === 'image') {
    return picture(avatar.uri)
  }
  if (upload) {
    return picture(upload)
  }
  if (avatar.kind !== 'mascot') {
    return (
      <View
        className={cn('items-center justify-center overflow-hidden bg-fill', radius)}
        style={frame}
      >
        <Text variant={letterVariant(size)} weight="medium" tone="muted">
          {avatar.text}
        </Text>
      </View>
    )
  }
  // The mascot pictures are transparent: their tile color goes behind, on a dark one the light rim, and
  // any outfit on top.
  const color = avatar.color ?? DEFAULT_BOT_AVATAR_COLOR
  return (
    <View className={cn('overflow-hidden', radius)} style={[frame, { backgroundColor: color }]}>
      {isDarkBotAvatarColor(color) ? (
        <Image
          source={mobileBotMascotRimAsset(avatar.id)}
          style={[StyleSheet.absoluteFill, frame]}
          accessibilityIgnoresInvertColors
        />
      ) : null}
      {avatar.outfit && mobileBotOutfitReplacesPicture(avatar.outfit) ? null : (
        <Image
          source={mobileBotMascotAsset(avatar.id)}
          style={[StyleSheet.absoluteFill, frame]}
          accessibilityIgnoresInvertColors
        />
      )}
      {avatar.outfit ? <OutfitLayer outfit={avatar.outfit} id={avatar.id} size={size} /> : null}
    </View>
  )
}

/** The mascot's cell of its outfit's sheet: the sheet drawn at `size` per cell, shifted under a `size` window. */
function OutfitLayer({
  outfit,
  id,
  size
}: {
  outfit: BotAvatarOutfit
  id: BotMascotId
  size: number
}) {
  const { sheet, left, top } = mobileBotOutfitAsset(outfit, id)
  return (
    <View className="absolute inset-0 overflow-hidden">
      <Image
        source={sheet}
        style={{
          position: 'absolute',
          left: left * size,
          top: top * size,
          width: size * OUTFIT_SHEET_COLUMNS,
          height: size * OUTFIT_SHEET_ROWS
        }}
        accessibilityIgnoresInvertColors
      />
    </View>
  )
}
