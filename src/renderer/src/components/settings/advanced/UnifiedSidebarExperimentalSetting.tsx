import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function UnifiedSidebarExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry(t).unifiedSidebar
  const view = unifiedSidebarView(settings)
  const startsIn = t('settings.unifiedSidebar.newChatsStartIn', 'New chats start in')
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-unified-sidebar"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={settings.experimentalUnifiedSidebar === true}
          onCheckedChange={(checked) =>
            void updateSettings({ experimentalUnifiedSidebar: checked })
          }
        />
      </div>
      {view ? (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 shrink space-y-0.5">
            <Label>{startsIn}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.unifiedSidebar.newChatsStartInDescription',
                'Last workspace opens where you were. New workspace always starts with its own copy.'
              )}
            </p>
          </div>
          <Select
            value={view.newChatsStartIn}
            onValueChange={(value) =>
              void updateSettings({
                unifiedSidebarView: {
                  ...settings.unifiedSidebarView,
                  newChatsStartIn: value === 'new' ? 'new' : 'last'
                }
              })
            }
          >
            <SelectTrigger size="sm" className="shrink-0" aria-label={startsIn}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="last">
                {t('settings.unifiedSidebar.lastWorkspace', 'Last workspace')}
              </SelectItem>
              <SelectItem value="new">{t('startPage.newWorkspace', 'New workspace')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
