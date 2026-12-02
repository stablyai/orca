import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { SettingsSection } from '../section-layout/SettingsSection'
import type { SettingsRenderContext } from '../page/settings-render-context'
import { OfficeSettingsPane } from './OfficeSettingsPane'

export function renderOfficeSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="office"
      title={t('office.settings.title', 'Office')}
      description={t(
        'office.settings.description',
        'Send work to several agents from one chat, and choose whether Office appears in the sidebar.'
      )}
      searchEntries={navigation.getSectionSearchEntries('office')}
    >
      {view.isSectionMounted('office') ? (
        <OfficeSettingsPane settings={model.settings} updateSettings={model.updateSettings} />
      ) : null}
    </SettingsSection>
  )
}
