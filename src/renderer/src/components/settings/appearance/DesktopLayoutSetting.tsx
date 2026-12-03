import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getDesktopLayoutOptions, getDesktopLayoutEntry } from './appearance-desktop-layout-search'

type DesktopLayout = NonNullable<GlobalSettings['desktopLayoutTheme']>

export function DesktopLayoutSetting({
  value,
  onChange,
  forceVisible
}: {
  value: DesktopLayout | undefined
  onChange: (value: DesktopLayout) => void
  forceVisible: boolean
}): React.JSX.Element {
  const desktopLayoutEntry = getDesktopLayoutEntry()
  return (
    <SearchableSetting
      {...desktopLayoutEntry}
      id={desktopLayoutEntry.targetSectionId}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={desktopLayoutEntry.title}
        description={desktopLayoutEntry.description}
        control={
          <SettingsSegmentedControl<DesktopLayout>
            ariaLabel={desktopLayoutEntry.title}
            value={value ?? 'default'}
            onChange={onChange}
            options={getDesktopLayoutOptions()}
          />
        }
      />
    </SearchableSetting>
  )
}
