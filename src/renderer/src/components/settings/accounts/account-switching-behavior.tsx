import { useTranslate } from '@/i18n/use-translate'
import { matchesSettingsSearch } from '../search/settings-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import {
  AutomaticAccountSwitchingSetting,
  type useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function AccountSwitchingBehavior({
  model,
  automaticSwitching
}: {
  model: AccountsPaneSectionModel
  automaticSwitching: ReturnType<typeof useAutomaticAccountSwitching>
}) {
  const t = useTranslate()
  const title = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  if (!automaticSwitching || !matchesSettingsSearch(model.searchQuery, { title })) {
    return null
  }
  return (
    <SettingsGroup>
      <AutomaticAccountSwitchingSetting label={title} switching={automaticSwitching} />
    </SettingsGroup>
  )
}
