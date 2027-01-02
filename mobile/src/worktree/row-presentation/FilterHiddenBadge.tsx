import { Text, View } from 'react-native'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { worktreeListRowStylesSheet } from './worktree-list-row-styles'

/** A row the sidebar filters hide but the list shows anyway (the active one, or a search match). */
export function FilterHiddenBadge() {
  const styles = useThemedStyles(worktreeListRowStylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={styles.folderBadge}
      accessibilityLabel={t(
        'components.worktreeListRow.filterHiddenHint',
        'Hidden by sidebar filters'
      )}
    >
      <Text style={styles.folderBadgeText}>
        {t('components.worktreeListRow.filterHidden', 'Hidden')}
      </Text>
    </View>
  )
}
