import { useId } from 'react'
import {
  BROWSER_PAGE_ZOOM_LEVELS,
  browserPageZoomLevelToPercent,
  normalizeBrowserPageZoomLevel
} from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getBrowserPaneSettingKeywords } from './browser-pane-search'
import { useTranslate } from '@/i18n/use-translate'

type BrowserDefaultZoomSettingProps = {
  value: number
  onChange: (value: number) => void
}

export function BrowserDefaultZoomSetting({
  value,
  onChange
}: BrowserDefaultZoomSettingProps): React.JSX.Element {
  const t = useTranslate()
  const zoomId = useId()
  const selectedZoomLevel = normalizeBrowserPageZoomLevel(value)

  return (
    <SearchableSetting
      title={t('auto.components.settings.BrowserDefaultZoomSetting.f3d989184e', 'Default zoom')}
      description={t(
        'auto.components.settings.BrowserDefaultZoomSetting.siteDefault',
        "Zoom for sites you haven't zoomed."
      )}
      keywords={getBrowserPaneSettingKeywords('defaultZoom')}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label htmlFor={zoomId}>
          {t('auto.components.settings.BrowserDefaultZoomSetting.f3d989184e', 'Default zoom')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.BrowserDefaultZoomSetting.siteDefault',
            "Zoom for sites you haven't zoomed."
          )}
        </p>
      </div>
      <Select value={String(selectedZoomLevel)} onValueChange={(next) => onChange(Number(next))}>
        <SelectTrigger id={zoomId} size="sm" className="w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {BROWSER_PAGE_ZOOM_LEVELS.map((level) => (
            <SelectItem key={level} value={String(level)} className="text-xs">
              {browserPageZoomLevelToPercent(level)}%
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
