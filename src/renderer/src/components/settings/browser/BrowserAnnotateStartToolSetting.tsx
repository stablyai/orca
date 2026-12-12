import { useId } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  BROWSER_ANNOTATE_BUTTON_START_SETTINGS,
  getEffectiveBrowserAnnotateButtonStartSetting,
  type BrowserAnnotateButtonStartSetting
} from '../../../../../shared/browser/element-grab/browser-annotate-start-tool'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { getBrowserAnnotateStartToolSearchEntry } from './browser-annotate-start-tool-search'

type BrowserAnnotateStartToolSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserAnnotateStartToolSetting({
  settings,
  updateSettings
}: BrowserAnnotateStartToolSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getBrowserAnnotateStartToolSearchEntry()
  const labelId = useId()
  const labels: Record<BrowserAnnotateButtonStartSetting, string> = {
    copy: t('settings.browser.annotateStartTool.grab', 'Grab'),
    annotate: t('settings.browser.annotateStartTool.annotate', 'Annotate'),
    draw: t('settings.browser.annotateStartTool.draw', 'Draw'),
    'last-used': t('settings.browser.annotateStartTool.lastUsed', 'Last used')
  }

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="flex items-start justify-between gap-4 py-3"
    >
      <div className="space-y-0.5">
        <Label id={labelId}>{entry.title}</Label>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <Select
        value={getEffectiveBrowserAnnotateButtonStartSetting(
          settings.browserAnnotateButtonStartTool
        )}
        onValueChange={(value) =>
          updateSettings({
            browserAnnotateButtonStartTool: getEffectiveBrowserAnnotateButtonStartSetting(value)
          })
        }
      >
        <SelectTrigger size="xs" className="w-36 shrink-0" aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {BROWSER_ANNOTATE_BUTTON_START_SETTINGS.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {labels[choice]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
