import type { ComponentProps } from 'react'
import { SettingsSearchScope } from '../section-layout/settings-section-search-context'
import { getAccountsAntigravitySearchEntries } from './accounts-search'
import { AntigravityAccountsSection } from './providers/AntigravityAccountsSection'
import { AntigravityUsageSourceSetting } from './providers/AntigravityUsageSourceSetting'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'

export function renderAntigravityAccountsBlock(
  scopeKey: string,
  props: ComponentProps<typeof AntigravityAccountsSection>,
  usageSettings: UsageHostSettingsModel,
  recordFeatureInteraction?: (feature: FeatureInteractionId) => void
): React.JSX.Element {
  return (
    <SettingsSearchScope key={scopeKey} entries={getAccountsAntigravitySearchEntries()}>
      <AntigravityAccountsSection {...props} />
      <AntigravityUsageSourceSetting
        usageSettings={usageSettings}
        recordFeatureInteraction={recordFeatureInteraction}
      />
    </SettingsSearchScope>
  )
}
