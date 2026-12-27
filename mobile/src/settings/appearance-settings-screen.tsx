import { useRouter } from 'expo-router'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import {
  setMobileAppearancePreference,
  useMobileAppearancePreference,
  type MobileAppearancePreference
} from '../theme/mobile-appearance'
import type { UsagePercentageDisplay } from '../../../src/shared/agent-usage/display/usage-percentage-display'
import {
  setUsagePercentageDisplay,
  useUsagePercentageDisplay
} from '../accounts/usage/usage-percentage-display-preference'
import {
  setFileExplorerCompactFolders,
  useFileExplorerCompactFolders
} from '../files/explorer/file-explorer-compact-folders-preference'
import { activityLayoutChoices } from '../host-screen/workspace-options/workspace-option-controls-copy'
import {
  setWorkspaceAgentLayout,
  useWorkspaceAgentLayout
} from '../home/list-style/workspace-agent-layout'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsScreen, SettingsSection } from './settings-screen-frame'
import { UiLanguageSettingsSection } from './ui-language-settings-section'

export function appearanceOptions(
  t: Translate
): { value: MobileAppearancePreference; label: string }[] {
  return [
    { value: 'system', label: t('settings.appearance.theme.system', 'System') },
    { value: 'light', label: t('settings.appearance.theme.light', 'Light') },
    { value: 'dark', label: t('settings.appearance.theme.dark', 'Dark') }
  ]
}

function usageDisplayOptions(t: Translate): { value: UsagePercentageDisplay; label: string }[] {
  return [
    { value: 'used', label: t('settings.appearance.usage.used', 'Used') },
    { value: 'remaining', label: t('settings.appearance.usage.remaining', 'Remaining') }
  ]
}

export default function AppearanceSettingsScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const preference = useMobileAppearancePreference()
  const usageDisplay = useUsagePercentageDisplay()
  const agentLayout = useWorkspaceAgentLayout()
  const compactFolders = useFileExplorerCompactFolders()
  const compactFoldersLabel = t('settings.appearance.files.compactFolders', 'Compact folders')

  return (
    <SettingsScreen
      title={t('settings.appearance.title', 'Appearance')}
      onBack={() => router.back()}
    >
      <SettingsSection
        first
        radioGroup
        title={t('settings.appearance.theme.heading', 'Theme')}
        footer={t(
          'settings.appearance.theme.description',
          'System follows this device’s light or dark setting.'
        )}
      >
        {appearanceOptions(t).map(({ value, label }) => (
          <ListRow
            key={value}
            title={label}
            selected={preference === value}
            onPress={() => {
              void setMobileAppearancePreference(value).catch(() => {})
            }}
          />
        ))}
      </SettingsSection>

      <SettingsSection
        radioGroup
        title={t('settings.appearance.usage.heading', 'Usage percentages')}
        footer={t(
          'settings.appearance.usage.description',
          'Usage bars on Home and Accounts show how much of each limit is used or left. Saved on this phone.'
        )}
      >
        {usageDisplayOptions(t).map(({ value, label }) => (
          <ListRow
            key={value}
            title={label}
            selected={usageDisplay === value}
            onPress={() => setUsagePercentageDisplay(value)}
          />
        ))}
      </SettingsSection>

      <SettingsSection
        radioGroup
        title={[
          t('homeSessions.segments.workspaces', 'Workspaces'),
          t('hostScreen.workspaceOptionControls.agentActivity', 'Agent activity')
        ].join(' · ')}
      >
        {activityLayoutChoices(t).map(({ id, label }) => (
          <ListRow
            key={id}
            title={label}
            selected={agentLayout === id}
            onPress={() => setWorkspaceAgentLayout(id)}
          />
        ))}
      </SettingsSection>

      <SettingsSection
        title={t('settings.appearance.files.heading', 'Files')}
        footer={t(
          'settings.appearance.files.compactFoldersDescription',
          'Show nested folders in one row, like src/main/kotlin.'
        )}
      >
        <ListRow
          title={compactFoldersLabel}
          accessory={
            <MobileSwitch
              accessibilityLabel={compactFoldersLabel}
              value={compactFolders}
              onValueChange={setFileExplorerCompactFolders}
            />
          }
        />
      </SettingsSection>

      <UiLanguageSettingsSection />
    </SettingsScreen>
  )
}
