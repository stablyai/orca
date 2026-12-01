import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ProfilesSettingsPane } from '../profiles/ProfilesSettingsPane'
import { SettingsSection } from '../section-layout/SettingsSection'
import type { SettingsRenderContext } from './settings-render-context'

export function renderProfilesSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  // Profiles belong to this desktop's data folder, whichever host the rest of Settings is showing.
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="profiles"
      title={t('orcaProfiles.manage.title', 'Profiles')}
      description={t(
        'orcaProfiles.manage.description',
        'Separate sets of projects and settings in this Orca. Switching does not restart it.'
      )}
      searchEntries={navigation.getSectionSearchEntries('profiles')}
    >
      {view.isSectionMounted('profiles') ? <ProfilesSettingsPane /> : null}
    </SettingsSection>
  ) : null
}
