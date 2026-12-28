import { useEffect, useState } from 'react'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { BrowserSitePermissionEntry } from '../../../../../shared/browser/site-settings/browser-site-permission'
import type { BrowserSessionProfile } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { SupportedUiLocale } from '../../../../../shared/i18n/ui-locale'
import { i18n, setRendererUiLanguage } from '@/i18n/i18n'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { BrowserSitePermissionsSetting } from './BrowserSitePermissionsSetting'

const MOCK_PROFILES: BrowserSessionProfile[] = [
  {
    id: 'default',
    scope: 'default',
    partition: 'persist:orca-browser',
    label: 'Default',
    source: null
  },
  {
    id: 'research-design',
    scope: 'isolated',
    partition: 'persist:orca-browser-research-design',
    label: 'Research and Design Team',
    source: null
  }
]

const MOCK_ENTRIES: BrowserSitePermissionEntry[] = [
  {
    origin: 'https://meet.example.com',
    decisions: {
      camera: 'allow',
      notifications: 'block',
      'external-app:zoommtg': 'allow'
    }
  }
]

function installMocks(): void {
  window.api.browser.sessionListProfiles = async () => MOCK_PROFILES
  window.api.browser.sitePermissionsList = async () => MOCK_ENTRIES
  window.api.browser.sitePermissionsSet = async () => MOCK_ENTRIES
}

function LocalizedSitePermissions({ locale }: { locale: SupportedUiLocale }): React.JSX.Element {
  const [readyLocale, setReadyLocale] = useState<string | null>(() =>
    i18n.language === locale ? locale : null
  )

  useEffect(() => {
    let active = true
    void setRendererUiLanguage(locale).then(() => {
      if (active) {
        setReadyLocale(locale)
      }
    })
    return () => {
      active = false
    }
  }, [locale])

  // Frame p-4 + px-4 matches settings-page-renderer's px-8 (32px per side).
  return (
    <div className="settings-view-shell bg-background text-foreground">
      <div className="px-4 py-2">
        <SettingsGroup>
          {readyLocale === locale ? <BrowserSitePermissionsSetting key={locale} /> : null}
        </SettingsGroup>
      </div>
    </div>
  )
}

async function waitForElement<T extends Element>(
  query: () => T | null,
  description: string,
  timeoutMs = 3000
): Promise<T> {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    const match = query()
    if (match) {
      return match
    }
    await new Promise((resolve) => setTimeout(resolve, 16))
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function selectLongProfile(frame: HTMLElement): Promise<void> {
  const profileTrigger = await waitForElement(
    () => frame.querySelector<HTMLButtonElement>('[data-slot="select-trigger"]'),
    'browser profile select trigger'
  )
  profileTrigger.click()
  const longOption = await waitForElement(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
        option.textContent?.includes('Research and Design Team')
      ) ?? null,
    'Research and Design Team profile option'
  )
  longOption.click()
  await new Promise(requestAnimationFrame)
  profileTrigger.blur()
}

function makeFixture(locale: SupportedUiLocale, width: number): ComponentFixture {
  return defineFixture({
    width,
    store: {
      settings: { ...getDefaultSettings('/fixture'), uiLanguage: locale },
      browserSessionProfilesByHostId: {
        [LOCAL_EXECUTION_HOST_ID]: MOCK_PROFILES
      }
    },
    setup: installMocks,
    render: () => <LocalizedSitePermissions locale={locale} />,
    interact: selectLongProfile
  })
}

export const enNarrow = makeFixture('en', 320)
export const enTypical = makeFixture('en', 784)
export const frNarrow = makeFixture('fr', 320)
export const frTypical = makeFixture('fr', 784)
export const ruNarrow = makeFixture('ru', 320)
export const ruTypical = makeFixture('ru', 784)
export const jaNarrow = makeFixture('ja', 320)
export const jaTypical = makeFixture('ja', 784)
export const deNarrow = makeFixture('de', 320)
export const ruDesktopCompactEdge = makeFixture('ru', 560)
