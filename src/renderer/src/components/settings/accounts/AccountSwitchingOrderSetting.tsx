import {
  AUTOMATIC_ACCOUNT_SWITCH_STRATEGIES,
  type AutomaticAccountSwitchStrategy
} from '#shared/settings/automatic-account-switching'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingInfoButton } from './setting-info-button'

function isStrategy(value: string): value is AutomaticAccountSwitchStrategy {
  return AUTOMATIC_ACCOUNT_SWITCH_STRATEGIES.some((strategy) => strategy === value)
}

/** Which saved account an automatic switch tries first. */
export function AccountSwitchingOrderSetting({
  value,
  onChange
}: {
  value: AutomaticAccountSwitchStrategy
  onChange: (value: AutomaticAccountSwitchStrategy) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('accounts.switchingOrder.title', 'Switching order')
  const howItWorks = t(
    'accounts.switchingOrder.howItWorks',
    'Orca compares the latest usage reading of each Claude or Codex account. Weeks that reset within a day of each other count as equal, and the larger Claude plan goes first. Accounts with under 20% left go last. Other providers follow your list.'
  )
  return (
    <SearchableSetting title={title} forceVisible>
      <SettingsRow
        label={title}
        labelAccessory={
          value === 'resets-first' ? (
            <SettingInfoButton
              label={t('accounts.switchingOrder.howItWorksLabel', 'How the order is chosen')}
              text={howItWorks}
            />
          ) : undefined
        }
        description={
          value === 'resets-first'
            ? t(
                'accounts.switchingOrder.resetsFirstDescription',
                'Uses the account whose week resets first, so its unused limit is not lost.'
              )
            : t(
                'accounts.switchingOrder.rotationDescription',
                'Tries the next account in your list.'
              )
        }
        control={
          <Select
            value={value}
            onValueChange={(next) => {
              if (isStrategy(next)) {
                onChange(next)
              }
            }}
          >
            <SelectTrigger size="sm" className="min-w-52 max-w-full" aria-label={title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="rotation">
                {t('accounts.switchingOrder.rotation', 'Follow my list')}
              </SelectItem>
              <SelectItem value="resets-first">
                {t('accounts.switchingOrder.resetsFirst', 'Soonest weekly reset')}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
    </SearchableSetting>
  )
}
