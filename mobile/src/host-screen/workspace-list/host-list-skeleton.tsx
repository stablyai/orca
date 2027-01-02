import { View } from 'react-native'
import { useDelayedReveal } from '../../home/feed-preview-layout'
import { FeedSkeletonRows } from '../../home/tabs/FeedSkeletonRows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const ROW_HEIGHTS = Array.from({ length: 9 }, () => 63)

/** Grey rows where a computer's workspaces will be, until it first answers. */
export function HostListSkeleton() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('worktree.hostWorkspaceListStates.loading', 'Loading workspaces…')}
      style={styles.list}
    >
      <FeedSkeletonRows
        kind="active"
        heights={ROW_HEIGHTS}
        plain
        revealed={useDelayedReveal(true)}
        pulse
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // The first project's name goes above its rows.
  list: { flex: 1, overflow: 'hidden', paddingTop: 44 }
}))
