import { useBotItemsDefault } from '../bots/use-bot-items-default'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from './settings-screen-frame'

/** Whether bot and group Items open on Needs you on this phone. */
export function BotItemsDefaultSettingsSection() {
  const t = useMobileTranslation()
  const { needsYou, setNeedsYou } = useBotItemsDefault()
  const label = t('settings.appearance.itemsNeedsYouOnly', 'Open Items with Needs you only')
  return (
    <SettingsSection
      footer={t(
        'settings.appearance.itemsNeedsYouOnlyDescription',
        'Applies to bots and groups on this phone. Clear the filter to see all items until you reopen the list.'
      )}
    >
      <ListRow
        title={label}
        accessory={
          <MobileSwitch accessibilityLabel={label} value={needsYou} onValueChange={setNeedsYou} />
        }
      />
    </SettingsSection>
  )
}
