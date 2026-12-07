import { Text, View } from 'react-native'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { stylesSheet } from '../mobile-accounts-screen-styles'

/** Where the long press is, and automatic switching read-only: the host refuses a phone's write to it. */
export function AccountManageFooter(props: { hint: boolean; automaticSwitching: boolean | null }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      {props.hint ? (
        <Text style={styles.groupNote}>
          {t(
            'accounts.manage.longPressHint',
            'Touch and hold an account to rename, reorder or remove it.'
          )}
        </Text>
      ) : null}
      {props.automaticSwitching === null ? null : (
        <View>
          <ListGroup>
            <ListRow
              title={t('accounts.manage.automaticSwitching', 'Automatic switching')}
              value={
                props.automaticSwitching
                  ? t('accounts.manage.on', 'On')
                  : t('accounts.manage.off', 'Off')
              }
            />
          </ListGroup>
          <Text style={styles.groupNote}>
            {t(
              'accounts.manage.automaticSwitchingDesktopOnly',
              'Turn automatic switching and paused accounts on or off from Orca Settings on desktop.'
            )}
          </Text>
        </View>
      )}
    </>
  )
}
