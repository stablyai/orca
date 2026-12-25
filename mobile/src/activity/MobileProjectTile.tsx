import { Text, View } from 'react-native'
import { softMarkColors } from '../../../src/shared/repository/appearance/repo-badge-color'
import { monogramFontScale } from '../../../src/shared/repository/appearance/repo-monogram'
import { MobileRepoIcon } from '../components/icons/MobileRepoIcon'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { ActivityProject } from './use-activity-projects'

// MobileRepoIcon's letters fill a small mark; at avatar size they need air.
const LETTERS_SCALE = 0.6
const GLYPH_SCALE = 0.55

/** A project's mark at avatar size, on the same tile shape as a bot's picture. */
export function MobileProjectTile(props: { project: ActivityProject; size: number }) {
  const styles = useThemedStyles(stylesSheet)
  const scheme = useMobileColorScheme()
  const { size } = props
  const { icon, color } = props.project
  const soft = softMarkColors(color, scheme)
  const frame = { width: size, height: size, borderRadius: size / 4 }
  if (icon.type === 'image') {
    return (
      <View style={[styles.tile, frame]}>
        <MobileRepoIcon repoIcon={icon} size={size} color={soft.foreground} />
      </View>
    )
  }
  return (
    <View style={[styles.tile, frame, { backgroundColor: soft.background }]}>
      {icon.type === 'letters' ? (
        <Text
          style={[
            styles.letters,
            {
              color: soft.foreground,
              fontSize: Math.round(size * monogramFontScale(icon.text) * LETTERS_SCALE)
            }
          ]}
          numberOfLines={1}
          allowFontScaling={false}
        >
          {icon.text}
        </Text>
      ) : (
        <MobileRepoIcon
          repoIcon={icon}
          size={Math.round(size * GLYPH_SCALE)}
          color={soft.foreground}
        />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  tile: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  letters: { fontWeight: '600' }
}))
