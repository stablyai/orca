import { useState } from 'react'
import { Icon, type UiIcon } from '../icon'
import { UserGlyph } from '../glyphs'
import { cn, Image, View } from '../primitives'
import { useUiColors } from '../theme/use-ui-colors'
import { Text, type TextVariant } from './Text'

// Paper Components › Avatar. People are circles; projects and things are rounded squares whose
// radius steps with size. Fallback chain: image, then initials, then icon.
export type AvatarSize = 24 | 32 | 40 | 56
export type AvatarShape = 'circle' | 'square'
export type AvatarStatus = 'online' | 'needsYou' | 'offline'

const SIZE_CLASS: Record<AvatarSize, string> = {
  24: 'size-6',
  32: 'size-8',
  40: 'size-10',
  56: 'size-14'
}

const SQUARE_RADIUS: Record<AvatarSize, string> = {
  24: 'rounded-sm',
  32: 'rounded-sm',
  40: 'rounded-md',
  56: 'rounded-lg'
}

const INITIALS_TEXT: Record<AvatarSize, TextVariant> = {
  24: 'caption',
  32: 'footnote',
  40: 'subhead',
  56: 'title'
}

const ICON_SIZE: Record<AvatarSize, 16 | 20 | 24> = { 24: 16, 32: 16, 40: 20, 56: 24 }

const STATUS_FILL: Record<AvatarStatus, string> = {
  online: 'bg-success',
  needsYou: 'bg-warning',
  offline: 'bg-faint-foreground'
}

// One letter fits a 24; two from the first and last word otherwise.
export function avatarInitials(name: string, size: AvatarSize): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = words[0]?.[0] ?? ''
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? '') : (words[0]?.[1] ?? '')
  return (size === 24 ? first : first + last).toUpperCase()
}

export type AvatarProps = {
  size?: AvatarSize
  shape?: AvatarShape
  imageUri?: string
  // Initials come from this name when there is no image.
  name?: string
  // Shown when there is neither an image nor a name.
  icon?: UiIcon
  // Never the only signal: the same state is in words elsewhere on the screen.
  status?: AvatarStatus
  // The surface behind the avatar, so the status dot's 2 pt ring matches it.
  statusRingClassName?: string
  className?: string
}

export function Avatar({
  size = 40,
  shape = 'circle',
  imageUri,
  name,
  icon = UserGlyph,
  status,
  statusRingClassName = 'border-background',
  className
}: AvatarProps) {
  const colors = useUiColors()
  const [imageFailed, setImageFailed] = useState(false)
  const radius = shape === 'circle' ? 'rounded-full' : cn(SQUARE_RADIUS[size], 'curve-continuous')
  const showImage = imageUri !== undefined && !imageFailed
  const initials = name ? avatarInitials(name, size) : ''
  return (
    <View className={cn('relative', SIZE_CLASS[size], className)}>
      <View className={cn('flex-1 items-center justify-center overflow-hidden bg-fill', radius)}>
        {showImage ? (
          <Image
            source={{ uri: imageUri }}
            className="size-full"
            resizeMode="cover"
            onError={() => setImageFailed(true)}
            accessibilityIgnoresInvertColors
          />
        ) : initials ? (
          <Text variant={INITIALS_TEXT[size]} weight="medium" tone="muted">
            {initials}
          </Text>
        ) : (
          <Icon icon={icon} size={ICON_SIZE[size]} color={colors.mutedForeground} />
        )}
        {showImage ? (
          <View
            pointerEvents="none"
            className={cn('absolute inset-0 border border-fill', radius)}
          />
        ) : null}
      </View>
      {status ? (
        <View
          className={cn(
            'absolute size-3 rounded-full border-2',
            shape === 'circle' ? '-right-0.5 -bottom-0.5' : '-right-1 -bottom-1',
            STATUS_FILL[status],
            statusRingClassName
          )}
        />
      ) : null}
    </View>
  )
}
