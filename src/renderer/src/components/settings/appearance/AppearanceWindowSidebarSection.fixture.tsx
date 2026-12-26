import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AppearanceWindowSidebarSection } from './AppearanceWindowSidebarSection'
import { useTranslate } from '@/i18n/use-translate'

const settings = { ...getDefaultSettings('/home/fixture'), botsEnabled: true }

// Same key as AppearancePane, so the group title follows the UI language.
function Shot(): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup
      title={t('auto.components.settings.AppearancePane.e90c5d745a', 'Window & sidebar')}
    >
      <AppearanceWindowSidebarSection settings={settings} updateSettings={() => {}} />
    </SettingsGroup>
  )
}

const shot = (width: number) =>
  defineFixture({
    width,
    store: { settings },
    render: () => <Shot />
  })

export const wide = shot(720)
export const narrow = shot(280)
