import { useThemedStyles } from '../theme/themed-styles'
import { Text } from 'react-native'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { memoryStylesSheet } from './phone-memory-controls'
import type { PhonePageSummary } from './phone-memory-rpc'
export function PhoneMemoryAttribution({ page }: { page: PhonePageSummary }) {
  const styles = useThemedStyles(memoryStylesSheet)
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const actor =
    page.actor.type === 'human'
      ? t('commander.memoryHuman', 'Human')
      : page.actor.type === 'commander'
        ? t('commander.memoryCommander', 'Commander')
        : t('commander.memoryAgent', 'Agent')
  return (
    <Text selectable style={styles.meta}>
      {[
        actor + ' · ' + page.actor.id,
        'v' + page.version,
        new Date(page.createdAt).toLocaleString(intlLocaleFor(locale))
      ].join(' · ')}
    </Text>
  )
}
