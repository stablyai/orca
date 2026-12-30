import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { useState } from 'react'
import { Image, StyleSheet, View } from 'react-native'
import { Icon, type IconSize } from '../icons/Icon'
import { Folder01Icon, UserIcon } from '../icons/icon-set'
import type { TextVariant } from '../theme/typography'
import { radius } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

export type AvatarSize = 24 | 32 | 40 | 56

// Initials type per size; 24 has room for one letter. Paper gives icon sizes for 24 and 40 only.
const SIZE_SPEC: Record<
  AvatarSize,
  { variant: TextVariant; letters: 1 | 2; icon: IconSize; squareRadius: number }
> = {
  24: { variant: 'caption', letters: 1, icon: 16, squareRadius: radius.sm },
  32: { variant: 'footnote', letters: 2, icon: 16, squareRadius: radius.sm },
  40: { variant: 'subhead', letters: 2, icon: 20, squareRadius: radius.md },
  56: { variant: 'title', letters: 2, icon: 24, squareRadius: radius.lg }
}

const DOT_SIZE = 8
const DOT_RING = 2
// Paper's raw image edge; no token.
const IMAGE_EDGE = '#0000000F'

const styles = uiStyleSheet(({ colors }) => ({
  frame: { flexShrink: 0 },
  avatar: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  fallback: { backgroundColor: colors.fill },
  imageEdge: { ...StyleSheet.absoluteFill, borderWidth: 1, borderColor: IMAGE_EDGE },
  // A padded wrapper, not boxShadow spread, so the ring also draws on Android before API 28.
  dotRing: {
    position: 'absolute',
    padding: DOT_RING,
    borderRadius: radius.full,
    backgroundColor: colors.background
  },
  // A circle's corner is inset, so its dot sits on the box corner; a square's dot overhangs by the ring.
  dotCircle: { right: -DOT_RING, bottom: -DOT_RING },
  dotSquare: { right: -2 * DOT_RING, bottom: -2 * DOT_RING },
  dot: { width: DOT_SIZE, height: DOT_SIZE, borderRadius: radius.full },
  success: { backgroundColor: colors.success },
  warning: { backgroundColor: colors.warning },
  faint: { backgroundColor: colors.faintForeground }
}))

// "Kelvin Amoaba" → KA, "orca-mobile" → OM, "Orca" → OR; punctuation never becomes a letter.
function initials(name: string, letters: 1 | 2): string {
  // A word starts with a letter or digit, so stray marks and emoji selectors never become initials.
  const words = name.toUpperCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []
  const first = Array.from(words[0] ?? '')
  const second = words.length > 1 ? Array.from(words.at(-1) ?? '')[0] : first[1]
  return [first[0], second].slice(0, letters).join('')
}

export type AvatarProps = {
  // Gives the initials and the spoken label; without it the avatar is decorative.
  name?: string
  imageUri?: string
  size?: AvatarSize
  // People are circles; projects and things are rounded squares.
  shape?: 'circle' | 'square'
  // Last in the fallback chain; defaults to a person or a folder by shape.
  icon?: IconSvgObject
  // Always paired with words elsewhere.
  status?: 'success' | 'warning' | 'faint'
}

/** Image → initials → icon. */
export function Avatar({
  name,
  imageUri,
  size = 40,
  shape = 'circle',
  icon,
  status
}: AvatarProps): React.JSX.Element {
  const s = useUiStyles(styles)
  const [loadedUri, setLoadedUri] = useState<string | null>(null)
  const [failedUri, setFailedUri] = useState<string | null>(null)
  const spec = SIZE_SPEC[size]
  const corner = { borderRadius: shape === 'circle' ? radius.full : spec.squareRadius }
  const label = name?.trim()
  const letters = label ? initials(label, spec.letters) : ''
  const showImage = Boolean(imageUri) && imageUri !== failedUri
  // One layer at a time: the fallback shows until the image has loaded, so it never shows through.
  const imageLoaded = showImage && imageUri === loadedUri
  return (
    <View
      style={[s.frame, { width: size, height: size }]}
      {...(label ? { accessible: true, role: 'img' as const, 'aria-label': label } : null)}
    >
      <View style={[s.avatar, corner, imageLoaded ? null : s.fallback]}>
        {imageLoaded ? null : letters ? (
          // The avatar is a fixed size, so its initials don't grow with Dynamic Type.
          <Text
            variant={spec.variant}
            weight="medium"
            tone="mutedForeground"
            maxFontSizeMultiplier={1}
          >
            {letters}
          </Text>
        ) : (
          <Icon
            icon={icon ?? (shape === 'circle' ? UserIcon : Folder01Icon)}
            size={spec.icon}
            tone="secondary"
          />
        )}
        {showImage ? (
          <Image
            key={imageUri}
            source={{ uri: imageUri }}
            style={StyleSheet.absoluteFill}
            // Android fades remote images in after onLoad; the fallback is already gone by then.
            fadeDuration={0}
            onLoad={() => setLoadedUri(imageUri ?? null)}
            onError={() => setFailedUri(imageUri ?? null)}
          />
        ) : null}
        {imageLoaded ? <View style={[s.imageEdge, corner]} /> : null}
      </View>
      {status ? (
        <View style={[s.dotRing, shape === 'circle' ? s.dotCircle : s.dotSquare]}>
          <View style={[s.dot, s[status]]} />
        </View>
      ) : null}
    </View>
  )
}
