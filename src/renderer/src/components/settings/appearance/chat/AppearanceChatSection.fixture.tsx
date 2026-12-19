import { useState } from 'react'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import {
  resolveNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AppearanceChatSection } from './AppearanceChatSection'
import { AppearanceChatWideWidthControl } from './AppearanceChatWideWidthControl'
import { getChatAppearanceEntriesByKey } from './chat-appearance-search'

function Preview({
  initialAppearance
}: {
  initialAppearance: NativeChatAppearanceSettings
}): React.JSX.Element {
  const [settings, setSettings] = useState<GlobalSettings>(() => ({
    ...getDefaultSettings('/home/fixture'),
    nativeChatAppearance: initialAppearance
  }))
  return (
    <div className="settings-view-shell bg-background p-4 text-foreground">
      <SettingsGroup title="Appearance">
        <AppearanceChatSection
          settings={settings}
          updateSettings={(updates) => setSettings((prev) => ({ ...prev, ...updates }))}
          forceVisiblePrimary
        />
      </SettingsGroup>
    </div>
  )
}

function appearanceFixture(
  width: number,
  initialAppearance: NativeChatAppearanceSettings,
  language: 'en' | 'ko' = 'en'
) {
  return defineFixture({
    width,
    render: () => <Preview initialAppearance={initialAppearance} />,
    interact: async () => {
      await setRendererUiLanguage(language)
    }
  })
}

export const comfortable = appearanceFixture(820, { width: 'comfortable' })
export const wideCustom = appearanceFixture(820, { width: 'wide', wideWidth: 1200 })
export const narrow = defineFixture({
  width: 390,
  render: () => {
    const appearance = resolveNativeChatAppearanceSettings({ width: 'wide', wideWidth: 1200 })
    const entries = getChatAppearanceEntriesByKey({
      increase: '⌘=',
      decrease: '⌘-',
      widen: '⌃⇧.',
      narrow: '⌃⇧,'
    })
    return (
      <div className="settings-view-shell bg-background p-4 text-foreground">
        <SettingsGroup title="Appearance">
          <AppearanceChatWideWidthControl
            appearance={appearance}
            entry={entries.wideWidth}
            shortcuts={{ widen: '⌃⇧.', narrow: '⌃⇧,' }}
            onChange={() => {}}
            forceVisible
          />
        </SettingsGroup>
      </div>
    )
  },
  interact: async () => {
    await setRendererUiLanguage('en')
  }
})
export const wideKorean = appearanceFixture(820, { width: 'wide', wideWidth: 1200 }, 'ko')
