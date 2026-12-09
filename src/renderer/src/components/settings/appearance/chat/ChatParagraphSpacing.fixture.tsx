import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { AppearanceChatSection } from './AppearanceChatSection'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ActiveSettingsSectionProvider } from '../../section-layout/SettingsSection'
import { NativeChatMarkdown } from '../../../native-chat/markdown/NativeChatMarkdown'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../../native-chat/appearance/native-chat-appearance-style'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

const REPLY = `The deployment is ready for a final review. The application starts cleanly and the health check responds as expected.

Before publishing, check the items below. A longer paragraph wraps naturally without changing the gap between its wrapped lines.

- Confirm that the release notes describe the behavior users will see.
- Check the staging preview at the window sizes your team uses.

Once these checks pass, publish the release and monitor the first requests.`

function updateSettings(updates: Partial<GlobalSettings>): void {
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, ...updates } } : {}
  )
}

function ParagraphSpacingPreview(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  if (!settings) {
    return null
  }
  return (
    <div className="space-y-6 bg-background p-4 text-foreground">
      <div className="settings-view-shell">
        <ActiveSettingsSectionProvider value="chat">
          <SettingsGroup title="Appearance">
            <AppearanceChatSection settings={settings} updateSettings={updateSettings} />
          </SettingsGroup>
        </ActiveSettingsSectionProvider>
      </div>
      <div
        className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} p-4`}
        style={nativeChatAppearanceStyle(settings)}
      >
        <NativeChatMarkdown variant="document" content={REPLY} className="text-sm" />
      </div>
    </div>
  )
}

function scene(width: number, paragraphSpacing = 100) {
  return defineFixture({
    width,
    store: { settingsSearchQuery: 'spacing' },
    setup: () => updateSettings({ nativeChatAppearance: { paragraphSpacing } }),
    render: () => <ParagraphSpacingPreview />
  })
}

export const current = scene(720)
export const spacious = scene(720, 200)
export const narrow = scene(390, 150)
