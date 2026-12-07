import { useTransition } from 'react'
import {
  AUTOMATIC_ACCOUNT_SWITCH_SECTION_ID,
  useAutomaticAccountSwitching
} from '@/components/provider-accounts/use-automatic-account-switching'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

export { useAutomaticAccountSwitching }

export function AutomaticAccountSwitchingSetting({
  label,
  switching: { enabled, save: saveSetting }
}: {
  label: string
  switching: Pick<NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>, 'enabled' | 'save'>
}): React.JSX.Element {
  const [saving, startTransition] = useTransition()
  return (
    <div id={AUTOMATIC_ACCOUNT_SWITCH_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup>
        <SearchableSetting title={label} forceVisible>
          <SettingsSwitchRow
            label={label}
            ariaLabel={label}
            checked={enabled}
            disabled={saving}
            onChange={() => startTransition(() => saveSetting(!enabled))}
          />
        </SearchableSetting>
      </SettingsGroup>
    </div>
  )
}
