import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  DEFAULT_BROWSER_ANNOTATE_BUTTON_TOOL,
  isBrowserAnnotateButtonTool,
  type BrowserAnnotateButtonTool
} from '../../../../../shared/browser/element-grab/browser-annotate-button-tool'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { getBrowserAnnotateButtonSearchEntry } from './browser-annotate-button-search'

type BrowserAnnotateButtonSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserAnnotateButtonSetting({
  settings,
  updateSettings
}: BrowserAnnotateButtonSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getBrowserAnnotateButtonSearchEntry()
  const value: BrowserAnnotateButtonTool =
    settings.browserAnnotateButtonTool === 'annotate'
      ? 'annotate'
      : DEFAULT_BROWSER_ANNOTATE_BUTTON_TOOL

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      id="browser-annotate-button"
      className="flex items-start justify-between gap-4 py-3"
    >
      <div className="space-y-0.5">
        <Label>{entry.title}</Label>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <Select
        value={value}
        onValueChange={(next) => {
          if (isBrowserAnnotateButtonTool(next)) {
            updateSettings({ browserAnnotateButtonTool: next })
          }
        }}
      >
        <SelectTrigger size="sm" className="w-36 shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="grab">{t('settings.browser.annotateButton.grab', 'Grab')}</SelectItem>
          <SelectItem value="annotate">
            {t('settings.browser.annotateButton.annotate', 'Annotate')}
          </SelectItem>
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
