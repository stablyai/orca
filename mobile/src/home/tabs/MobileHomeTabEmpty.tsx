import type { AppIcon } from '../../components/icons/app-icons'
import { View } from 'react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** A Home tab with nothing to list: every screen's empty state, its glyph, a title and a line. */
export function MobileHomeTabEmpty(props: {
  icon: AppIcon
  title: string
  message?: string
  /** Centres in the space it is given, for a tab with nothing else on it but a foot. */
  centred?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={props.centred ? styles.centred : styles.top}>
      <MobileStateView icon={props.icon} title={props.title} message={props.message} />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  centred: { flex: 1 },
  // In a scrolling list the state sits a little below the bar rather than mid-screen.
  top: { marginTop: spacing.xxl }
}))
