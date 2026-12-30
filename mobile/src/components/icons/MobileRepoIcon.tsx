import {
  Bot,
  Box,
  Braces,
  Briefcase,
  Building2,
  Code2,
  Cpu,
  Database,
  Folder,
  Gauge,
  Globe,
  Layers,
  type LucideIcon,
  Package,
  Palette,
  Rocket,
  Server,
  Shapes,
  Sparkles,
  SquareTerminal,
  Wrench
} from 'lucide-react-native'
import { useState } from 'react'
import { Image, Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native'
import type { MobileRenderableRepoIcon } from '../../host-screen/host-screen-reply-schema'
import { softMarkColors } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { monogramFontScale } from '../../../../src/shared/repository/appearance/repo-monogram'
import { radii } from '../../theme/mobile-theme'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'

// Match desktop repo-icon picker’s lucide glyphs so mobile project headers retain chosen icons.
export const REPO_LUCIDE_ICONS: Record<string, LucideIcon> = {
  Folder,
  Code2,
  SquareTerminal,
  Bot,
  Package,
  Database,
  Globe,
  Server,
  Layers,
  Box,
  Braces,
  Briefcase,
  Building2,
  Cpu,
  Gauge,
  Palette,
  Rocket,
  Shapes,
  Sparkles,
  Wrench
}

type Props = {
  // Accept decoded catalog icon fields (type/src/label/emoji/name), not unused source; RepoIcon remains compatible.
  repoIcon?: MobileRenderableRepoIcon | null
  size?: number
  color?: string
  /** Drains images and emoji of color too, to sit beside muted text; the rest takes `color`. */
  grey?: boolean
}

// Render desktop-style custom image/emoji/lucide with Folder fallback, never bare project dot.
export function MobileRepoIcon({ repoIcon, size = 14, color: colorProp, grey = false }: Props) {
  const scheme = useMobileColorScheme()
  const colors = useMobileColors()
  const color = colorProp ?? colors.textSecondary
  // Keyed by src so a changed icon gets a fresh try; the page shell refuses every https load.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (repoIcon?.type === 'image' && repoIcon.src !== failedSrc) {
    const { src } = repoIcon
    return (
      <Image
        source={{ uri: src }}
        style={[{ width: size, height: size, borderRadius: radii.mark }, grey && GREY]}
        accessibilityLabel={repoIcon.label}
        onError={() => setFailedSrc(src)}
      />
    )
  }
  if (repoIcon?.type === 'letters') {
    // Same soft tint as desktop: a wash of the color with same-hue letters.
    const soft = grey
      ? { background: colors.translucentFill, foreground: color }
      : softMarkColors(color, scheme)
    return (
      <View
        style={[
          styles.letters,
          { width: size, height: size, borderRadius: radii.mark, backgroundColor: soft.background }
        ]}
      >
        <Text
          style={[
            styles.lettersText,
            {
              color: soft.foreground,
              fontSize: size * monogramFontScale(repoIcon.text)
            }
          ]}
          numberOfLines={1}
          allowFontScaling={false}
        >
          {repoIcon.text}
        </Text>
      </View>
    )
  }
  if (repoIcon?.type === 'emoji') {
    return (
      <Text style={[styles.emoji, { fontSize: size }, grey && GREY]} allowFontScaling={false}>
        {repoIcon.emoji}
      </Text>
    )
  }
  const Icon = (repoIcon?.type === 'lucide' && REPO_LUCIDE_ICONS[repoIcon.name]) || Folder
  return (
    <View style={styles.glyph}>
      <Icon size={size} color={color} strokeWidth={2} />
    </View>
  )
}

// iOS draws no greyscale on native views, so there the icon only fades.
const GREY: Pick<ViewStyle, 'opacity' | 'filter'> = {
  opacity: 0.6,
  filter: Platform.OS === 'web' ? 'grayscale(1)' : [{ grayscale: 1 }]
}

const styles = StyleSheet.create({
  letters: {
    alignItems: 'center',
    justifyContent: 'center'
  },
  lettersText: {
    fontWeight: '600'
  },
  emoji: {
    textAlign: 'center'
  },
  glyph: {
    alignItems: 'center',
    justifyContent: 'center'
  }
})
