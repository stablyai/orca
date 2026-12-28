import { useState } from 'react'
import { PickerModal } from '../components/sheets/PickerModal'
import {
  USAGE_DISPLAY_PROVIDERS,
  getProviderDisplayName
} from '../../../src/shared/agent-usage/display/usage-provider-windows'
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
  useUsageOverrides,
  setUsageOverrides,
  useUsagePercentageDisplay
} from '../accounts/usage/usage-percentage-display-preference'
import {
  setFileExplorerCompactFolders,
  useFileExplorerCompactFolders
} from '../files/explorer/file-explorer-compact-folders-preference'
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
  const overrides = useUsageOverrides()
  const [provider, setProvider] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const defaultLabel = t('settings.nativeChatText.spacingDefault', 'Default')
  const agents = t('home.tabs.agents', 'Agents')
  const choices = [{ value: 'default' as const, label: defaultLabel }, ...usageDisplayOptions(t)]
  const providerOptions = USAGE_DISPLAY_PROVIDERS.map((id) => ({
    value: id,
    label: getProviderDisplayName(id),
    subtitle: choices.find((option) => option.value === overrides?.[id])?.label ?? defaultLabel
  }))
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

      <SettingsSection>
        <ListRow
          title={agents}
          disabled={!overrides}
          picker
          value={provider ? getProviderDisplayName(provider) : undefined}
          onPress={() => setChoosing(true)}
        />
      </SettingsSection>
      <PickerModal
        visible={choosing}
        title={agents}
        options={providerOptions}
        selected={provider ?? ''}
        onSelect={setProvider}
        onClose={() => setChoosing(false)}
      />
      {provider && overrides ? (
        <SettingsSection radioGroup title={getProviderDisplayName(provider)}>
          {choices.map(({ value, label }) => (
            <ListRow
              key={value}
              title={label}
              selected={(overrides[provider] ?? 'default') === value}
              onPress={() => {
                const next = { ...overrides }
                if (value === 'default') {
                  delete next[provider]
                } else {
                  next[provider] = value
                }
                setUsageOverrides(next)
              }}
            />
          ))}
        </SettingsSection>
      ) : null}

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
