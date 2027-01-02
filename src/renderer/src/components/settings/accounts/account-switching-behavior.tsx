import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import { useTranslate } from '@/i18n/use-translate'
import { matchesSettingsSearch } from '../search/settings-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { getAutomaticSwitchingSearchEntries } from './accounts-search'
import {
  AutomaticAccountSwitchingSetting,
  type useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function AccountSwitchingBehavior({
  model,
  automaticSwitching,
  rotates
}: {
  model: AccountsPaneSectionModel
  automaticSwitching: ReturnType<typeof useAutomaticAccountSwitching>
  rotates: (provider: AutomaticAccountSwitchProvider) => boolean
}) {
  const t = useTranslate()
  const title = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  if (
    !automaticSwitching ||
    !matchesSettingsSearch(model.searchQuery, getAutomaticSwitchingSearchEntries())
  ) {
    return null
  }
  return (
    <SettingsGroup>
      <AutomaticAccountSwitchingSetting
        label={title}
        switching={automaticSwitching}
        rotates={rotates}
      />
    </SettingsGroup>
  )
}
