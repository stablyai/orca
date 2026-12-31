import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import { useTranslate } from '@/i18n/use-translate'
import { getSwitchingOrderSearchEntry } from './accounts-search'
import { matchesSettingsSearch } from '../search/settings-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import {
  AutomaticAccountSwitchingSetting,
  type useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'
import { AccountSwitchingOrderSetting } from './account-switching-order-setting'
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
  const entries = [{ title }, getSwitchingOrderSearchEntry()]
  if (!automaticSwitching || !matchesSettingsSearch(model.searchQuery, entries)) {
    return null
  }
  return (
    <SettingsGroup>
      <AutomaticAccountSwitchingSetting
        label={title}
        switching={automaticSwitching}
        rotates={rotates}
      />
      {automaticSwitching.strategy ? (
        <AccountSwitchingOrderSetting
          value={automaticSwitching.strategy.value}
          onChange={automaticSwitching.strategy.save}
        />
      ) : null}
    </SettingsGroup>
  )
}
