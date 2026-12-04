// Delete bot's opt-in on the phone: the desktop confirm's "Also delete its folder" tick, as a switch.
import { View } from 'react-native'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

/** What happens to the folder, as the switch says. `folderPath` is null until the host's folder is read. */
export function deleteBotMessage(
  t: Translate,
  deleteFolder: boolean,
  folderPath: string | null,
  host: string
): string {
  if (deleteFolder) {
    return folderPath
      ? t(
          'bots.settings.deleteDetailWithFolder',
          'Its folder at {{path}} on {{host}} is deleted too, with its soul, memory and skills.',
          { path: folderPath, host }
        )
      : t(
          'bots.settings.deleteDetailWithFolderNoPath',
          'Its folder on {{host}} is deleted too, with its soul, memory and skills.',
          { host }
        )
  }
  return folderPath
    ? t('bots.settings.deleteDetail', 'Its folder stays at {{path}}, with its soul and memory.', {
        path: folderPath
      })
    : t(
        'bots.settings.deleteDetailNoPath',
        'Its folder stays on {{host}}, with its soul and memory.',
        {
          host
        }
      )
}

/** Off by default; on, it warns that the folder can't come back. */
export function MobileBotDeleteFolderOption(props: {
  on: boolean
  onChange: (on: boolean) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const label = t('bots.settings.deleteFolder', 'Also delete its folder')
  return (
    <View style={styles.root}>
      <ListGroup>
        <ListRow
          title={label}
          accessory={
            <MobileSwitch
              value={props.on}
              onValueChange={props.onChange}
              accessibilityLabel={label}
            />
          }
        />
      </ListGroup>
      {props.on ? (
        <SettingsNote error>
          {t('bots.settings.deleteFolderWarning', "This can't be undone.")}
        </SettingsNote>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  root: { marginTop: spacing.md }
}))
