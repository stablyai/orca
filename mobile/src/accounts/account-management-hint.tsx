import { Text, View } from 'react-native'
import { User } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../theme/themed-styles'
import { stylesSheet } from './mobile-accounts-screen-styles'

export function AccountManagementHint() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.footerHint}>
      <User size={14} color={colors.textMuted} />
      <Text style={styles.footerHintText}>
        {t(
          'accounts.screen.manageAccountsHint',
          'Add or re-authenticate accounts from desktop Settings → Accounts.'
        )}
      </Text>
    </View>
  )
}
