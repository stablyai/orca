import { useEffect } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Label } from '../../../ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { getBrowserLinkRoutingDescription } from './browser-link-routing-copy'
import { useConfiguredExternalBrowserName } from './use-configured-external-browser'

type BrowserLinkRoutingSettingProps = {
  settings: GlobalSettings
  isMac: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

const ORCA_VALUE = 'orca'
const SYSTEM_VALUE = 'system'
// Prefix browser ids so an installed browser can never collide with the fixed options.
const BROWSER_VALUE_PREFIX = 'browser:'

function linkDestinationValue(settings: GlobalSettings): string {
  if (settings.openLinksInApp) {
    return ORCA_VALUE
  }
  return settings.externalBrowserId
    ? `${BROWSER_VALUE_PREFIX}${settings.externalBrowserId}`
    : SYSTEM_VALUE
}

function linkDestinationUpdates(value: string): Partial<GlobalSettings> {
  return {
    openLinksInApp: value === ORCA_VALUE,
    externalBrowserId: value.startsWith(BROWSER_VALUE_PREFIX)
      ? value.slice(BROWSER_VALUE_PREFIX.length)
      : null,
    openLinksInAppPreferencePrompted: true
  }
}

export function BrowserLinkRoutingSetting({
  settings,
  isMac,
  updateSettings
}: BrowserLinkRoutingSettingProps): React.JSX.Element {
  const t = useTranslate()
  const installedBrowsers = useAppStore((s) => s.installedBrowsers)
  const loadInstalledBrowsers = useAppStore((s) => s.loadInstalledBrowsers)
  const externalBrowserName = useConfiguredExternalBrowserName()
  // Re-read so browsers installed or removed since startup show up in the picker.
  useEffect(() => {
    void loadInstalledBrowsers({ forceRefresh: true })
  }, [loadInstalledBrowsers])

  const title = t('auto.components.settings.BrowserPane.7a366a05e1', 'Link routing')
  const description = getBrowserLinkRoutingDescription(
    { isMac },
    settings.openLinksInAppModifierInverts === true,
    t,
    externalBrowserName
  )
  const loading = installedBrowsers === null
  const missingBrowserId =
    !loading &&
    !settings.openLinksInApp &&
    settings.externalBrowserId &&
    !installedBrowsers.some((browser) => browser.id === settings.externalBrowserId)
      ? settings.externalBrowserId
      : null

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getBrowserPaneSettingKeywords('linkRouting', { isMac })}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Select
        value={loading ? '' : linkDestinationValue(settings)}
        disabled={loading}
        onValueChange={(next) => updateSettings(linkDestinationUpdates(next))}
      >
        <SelectTrigger aria-label={title} size="sm" className="w-56 shrink-0">
          <SelectValue
            placeholder={t(
              'auto.components.settings.BrowserLinkRoutingSetting.loadingBrowsers',
              'Loading browsers…'
            )}
          />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ORCA_VALUE}>
            {t(
              'auto.components.terminal.pane.TerminalLinkActionPopover.orcaBrowser',
              'Orca Browser'
            )}
          </SelectItem>
          <SelectItem value={SYSTEM_VALUE}>
            {t(
              'auto.components.settings.BrowserLinkRoutingSetting.systemDefaultBrowser',
              'System default browser'
            )}
          </SelectItem>
          {installedBrowsers?.length || missingBrowserId ? <SelectSeparator /> : null}
          {installedBrowsers?.map((browser) => (
            <SelectItem key={browser.id} value={`${BROWSER_VALUE_PREFIX}${browser.id}`}>
              {browser.name}
            </SelectItem>
          ))}
          {missingBrowserId ? (
            <SelectItem value={`${BROWSER_VALUE_PREFIX}${missingBrowserId}`}>
              {t(
                'auto.components.settings.BrowserLinkRoutingSetting.unavailableBrowser',
                'Unavailable browser (using system default)'
              )}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
