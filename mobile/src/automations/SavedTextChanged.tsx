import { useContext } from 'react'
import { Text } from 'react-native'
import {
  InsideListGroupContext,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow
} from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { automationStylesSheet } from './automation-styles'

/** Under typed text whose saved copy is no longer the one it started from. */
export function SavedTextChanged(props: { disabled: boolean; onUseSaved: () => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const automationStyles = useThemedStyles(automationStylesSheet)
  const grouped = useContext(InsideListGroupContext)
  const useSaved = (
    <ListRow
      title={t('automations.botTarget.useStoredText', 'Use the saved text')}
      accent
      disabled={props.disabled}
      onPress={props.onUseSaved}
    />
  )
  return (
    <>
      <Text
        accessibilityLiveRegion="polite"
        style={[automationStyles.meta, styles.changed, grouped && styles.grouped]}
      >
        {t(
          'automations.botTarget.changedSinceTyped',
          'The saved text has changed since you typed this. Saving replaces it.'
        )}
      </Text>
      {grouped ? useSaved : <ListGroup>{useSaved}</ListGroup>}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  changed: { color: colors.statusAmberText, paddingHorizontal: LIST_ROW_PADDING },
  grouped: { paddingTop: spacing.sm }
}))
