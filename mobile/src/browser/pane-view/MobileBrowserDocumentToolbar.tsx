import { Text, View } from 'react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

export function MobileBrowserDocumentToolbar({
  shared,
  onToggle
}: {
  shared: boolean
  onToggle: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const local = t('browser.previewMode.localPreview', 'Local HD preview')
  const desktop = t('browser.previewMode.sharedDesktop', 'Shared desktop')

  return (
    <View style={styles.row}>
      <Text style={styles.label}>{shared ? desktop : local}</Text>
      <MobileStateButton label={shared ? local : desktop} onPress={onToggle} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  label: { color: colors.textSecondary, fontSize: typography.metaSize }
}))
