import { ListFilter } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** The header's filter, beside Settings on every tab that has one; its badge counts what is set. */
export function HomeFilterButton(props: { count: number; label?: string; onPress: () => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { count } = props
  return (
    <View>
      <NavBarButton
        icon={ListFilter}
        accessibilityLabel={
          count === 0
            ? (props.label ?? t('agents.filterSheet.title', 'Filter'))
            : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count })
        }
        onPress={props.onPress}
      />
      {count > 0 ? (
        <View style={styles.badge} pointerEvents="none">
          <Text style={styles.text}>{count}</Text>
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBlue
  },
  text: { ...type.badge, color: colors.onAccent }
}))
