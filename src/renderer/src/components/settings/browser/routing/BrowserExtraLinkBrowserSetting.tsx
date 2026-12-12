import { useEffect, useState } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { InstalledBrowser } from '../../../../../../shared/browser/installed-browsers/installed-browser'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../../form-controls/SettingsSearchableSelect'
import {
  getExtraLinkBrowserDescription,
  getExtraLinkBrowserTitle
} from './browser-extra-link-browser-copy'

const NO_EXTRA_BROWSER = 'none'

type BrowserExtraLinkBrowserSettingProps = {
  settings: Pick<GlobalSettings, 'extraLinkBrowser'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserExtraLinkBrowserSetting({
  settings,
  updateSettings
}: BrowserExtraLinkBrowserSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const listInstalledBrowsers = isWebClientLocation()
    ? undefined
    : window.api?.shell?.listInstalledBrowsers
  const [browsers, setBrowsers] = useState<InstalledBrowser[] | null>(null)

  useEffect(() => {
    if (!listInstalledBrowsers) {
      return
    }
    let cancelled = false
    listInstalledBrowsers()
      .catch(() => [])
      .then((found) => {
        if (!cancelled) {
          setBrowsers(found)
        }
      })
    return () => {
      cancelled = true
    }
  }, [listInstalledBrowsers])

  if (!listInstalledBrowsers) {
    return null
  }

  const selected = settings.extraLinkBrowser ?? null
  const detected = browsers ?? []
  const selectedMissing =
    selected !== null &&
    browsers !== null &&
    !detected.some((browser) => browser.id === selected.id)
  const options = [
    {
      value: NO_EXTRA_BROWSER,
      label: t('settings.browser.extraLinkBrowser.none', 'None')
    },
    ...detected.map((browser) => ({ value: browser.id, label: browser.name })),
    ...(selected && (selectedMissing || browsers === null)
      ? [
          {
            value: selected.id,
            label: selected.name,
            ...(selectedMissing
              ? {
                  detail: t(
                    'settings.browser.extraLinkBrowser.notFound',
                    'Not found on this computer'
                  )
                }
              : {})
          }
        ]
      : [])
  ]

  return (
    <SettingsRow
      label={getExtraLinkBrowserTitle(t)}
      description={getExtraLinkBrowserDescription(t)}
      control={
        <SettingsSearchableSelect
          ariaLabel={getExtraLinkBrowserTitle(t)}
          value={selected?.id ?? NO_EXTRA_BROWSER}
          fitValue
          groups={[{ key: 'browsers', options }]}
          searchPlaceholder={t('settings.browser.extraLinkBrowser.search', 'Search browsers')}
          emptyText={t('settings.browser.extraLinkBrowser.empty', 'No browsers found')}
          onValueChange={(value) => {
            const browser = detected.find((candidate) => candidate.id === value)
            updateSettings({
              extraLinkBrowser: browser ? { id: browser.id, name: browser.name } : null
            })
          }}
        />
      }
    />
  )
}
