import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue
} from '@/components/ui/select'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getChatMcpAppViewsSearchEntry } from './chat-mcp-app-views-search'

type NativeChatMcpAppViewsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}

export function NativeChatMcpAppViewsSetting({
  settings,
  updateSettings,
  forceVisible = false
}: NativeChatMcpAppViewsSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const entry = getChatMcpAppViewsSearchEntry()
  const query = useAppStoreKey('settingsSearchQuery')
  // Skip the whole group, not just its row, so a filtered-out row leaves no empty slot.
  if (!forceVisible && !matchesSettingsSearch(query, [entry])) {
    return null
  }
  return (
    <SettingsGroup>
      <SearchableSetting
        {...entry}
        id="chat-mcp-app-views"
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsRow
          label={entry.title}
          description={entry.description}
          control={
            <Select
              value={settings.nativeChatMcpAppViews ?? 'expanded'}
              onValueChange={(value) => {
                if (value === 'expanded' || value === 'collapsed' || value === 'disabled') {
                  updateSettings({ nativeChatMcpAppViews: value })
                }
              }}
            >
              <SelectTrigger aria-label={entry.title} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="expanded">
                  {t('components.settings.nativeChat.mcpAppExpanded', 'Always show')}
                </SelectItem>
                <SelectItem value="collapsed">
                  {t('components.settings.nativeChat.mcpAppCollapsed', 'Collapsed')}
                </SelectItem>
                <SelectItem value="disabled">
                  {t('components.settings.nativeChat.mcpAppDisabled', 'Disabled')}
                </SelectItem>
              </SelectContent>
            </Select>
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
