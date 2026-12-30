import { useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  HOME_AUTO_CONNECT_LIMIT_CHOICES,
  setHomeAutoConnectLimitChoice,
  useHomeAutoConnectLimitChoice,
  type HomeAutoConnectLimitChoice
} from '../transport/hosts/home-auto-connect-limit-preference'
import { SettingsSection } from './settings-screen-frame'

export function HostAutoConnectLimitSection() {
  const t = useMobileTranslation()
  const limit = useHomeAutoConnectLimitChoice()
  const [sheetOpen, setSheetOpen] = useState(false)

  const formatChoice = (choice: HomeAutoConnectLimitChoice) =>
    choice === 'all' ? t('settings.hosts.autoConnectLimitAll', 'All') : choice

  return (
    <>
      <SettingsSection>
        <ListRow
          title={t('settings.hosts.autoConnectLimitTitle', 'Auto-connected hosts')}
          subtitle={t(
            'settings.hosts.autoConnectLimitHint',
            'Most recently used desktops kept connected on Home'
          )}
          value={formatChoice(limit)}
          navigates
          onPress={() => setSheetOpen(true)}
        />
      </SettingsSection>
      <ActionSheetModal
        visible={sheetOpen}
        title={t('settings.hosts.autoConnectLimitTitle', 'Auto-connected hosts')}
        subtitle={t(
          'settings.hosts.autoConnectLimitHint',
          'Most recently used desktops kept connected on Home'
        )}
        actions={HOME_AUTO_CONNECT_LIMIT_CHOICES.map((choice) => ({
          id: choice,
          label: formatChoice(choice),
          checked: limit === choice,
          onPress: () => {
            setHomeAutoConnectLimitChoice(choice)
            setSheetOpen(false)
          }
        }))}
        cancelLabel={t('common.cancel', 'Cancel')}
        onClose={() => setSheetOpen(false)}
      />
    </>
  )
}
