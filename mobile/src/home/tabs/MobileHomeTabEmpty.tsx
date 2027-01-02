import type { LucideIcon } from 'lucide-react-native'
import { View } from 'react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** A Home tab with nothing to list: every screen's empty state, its glyph, a title and a line. */
export function MobileHomeTabEmpty(props: {
  icon: LucideIcon
  title: string
  message?: string
  action?: { label: string; onPress: () => void }
  /** Centres in the space it is given, for a tab with nothing else on it but a foot. */
  centred?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={props.centred ? styles.centred : styles.top}>
      <MobileStateView
        icon={props.icon}
        title={props.title}
        message={props.message}
        action={props.action}
      />
    </View>
  )
}

/** A tab with nothing kept from before, while no paired computer answers. */
export function MobileHomeTabOffline({ icon }: { icon: LucideIcon }) {
  const t = useMobileTranslation()
  return (
    <MobileHomeTabEmpty
      icon={icon}
      title={t('common.offline.waiting', 'Waiting for your computer')}
      message={t(
        'worktree.hostWorkspaceListStates.checkHost',
        'Check that your computer is awake and Orca is running'
      )}
    />
  )
}

const stylesSheet = themedStyleSheet(() => ({
  centred: { flex: 1 },
  // In a scrolling list the state sits a little below the bar rather than mid-screen.
  top: { marginTop: spacing.xxl }
}))
