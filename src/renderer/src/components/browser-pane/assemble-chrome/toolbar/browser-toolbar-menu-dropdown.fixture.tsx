import { useEffect, useRef, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import BrowserAddressBar from '../address-bar/BrowserAddressBar'
import { BrowserChromeToolbar } from './browser-chrome-toolbar'
import { BrowserToolbarMenuDropdown } from './browser-toolbar-menu-dropdown'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type { DetectedImportBrowser } from '@/lib/browser/cookies/browser-data-import-model'
import {
  chrome,
  SEEDED_BROWSERS,
  setupImportExample
} from '@/components/browser-pane/import/browser-import-fixtures'

const noop = (): void => {}
const LOCAL_PAGE_ROUTE = { kind: 'local' } satisfies BrowserPageCookieImportRoute

const PROFILES: BrowserSessionProfile[] = [
  {
    id: 'default',
    scope: 'default',
    partition: 'persist:orca-browser',
    label: 'Default',
    source: null
  },
  {
    id: 'fixture-work',
    scope: 'isolated',
    partition: 'persist:orca-browser-fixture-work',
    label: 'Work',
    source: null
  }
]

const LONG_PROFILE_ID = 'fixture-long'

const PROFILES_WITH_LONG: BrowserSessionProfile[] = [
  ...PROFILES,
  {
    id: LONG_PROFILE_ID,
    scope: 'isolated',
    partition: 'persist:orca-browser-fixture-long',
    label: 'Work — Engineering Staging Account 2026-long',
    source: null
  }
]

const MANY_PROFILES: BrowserSessionProfile[] = [
  PROFILES[0],
  ...Array.from({ length: 24 }, (_, index) => ({
    id: `fixture-profile-${index + 1}`,
    scope: 'isolated' as const,
    partition: `persist:orca-browser-fixture-profile-${index + 1}`,
    label:
      index === 11
        ? 'Work — Engineering Staging Account 2026-long'
        : `Workspace Profile ${index + 1}`,
    source: null
  }))
]

const listLoaded = async (): Promise<boolean> => true

function Toolbar({
  detectedBrowsers = SEEDED_BROWSERS,
  detectedBrowsersLoaded = true,
  onFetchDetectedBrowsers = listLoaded,
  pageRoute = LOCAL_PAGE_ROUTE,
  profiles = PROFILES,
  effectiveProfileId = 'default'
}: {
  detectedBrowsers?: DetectedImportBrowser[]
  detectedBrowsersLoaded?: boolean
  onFetchDetectedBrowsers?: () => Promise<boolean>
  pageRoute?: BrowserPageCookieImportRoute
  profiles?: BrowserSessionProfile[]
  effectiveProfileId?: string
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  return (
    <div className="h-[560px]">
      <BrowserChromeToolbar
        controls={{
          canGoBack: true,
          canGoForward: false,
          goBack: noop,
          goForward: noop,
          reload: noop,
          navigate: noop
        }}
        addressSlot={
          <BrowserAddressBar
            pageId="fixture-page"
            value="localhost:5173/settings"
            inputRef={inputRef}
            onChange={noop}
            onSubmit={noop}
            onNavigate={noop}
          />
        }
        elementTools={{
          activeIntent: null,
          onStartIntent: noop,
          disabled: false,
          grabShortcutLabel: '⌘C',
          annotateShortcutLabel: '⇧⌘C',
          annotationCount: 0
        }}
        markup={{ active: false, disabled: false, onToggle: noop, canShowDiscoveryHint: false }}
        notes={{ onCopyAll: noop, onClear: noop }}
        overflowMenu={(overflow) => (
          <BrowserToolbarMenuDropdown
            extensionDiscoveryTarget={false}
            browserPageId="fixture-page"
            menuOpen={open}
            onMenuOpenChange={setOpen}
            profile={{
              browserPageId: 'fixture-page',
              allProfiles: profiles,
              effectiveProfileId,
              onSwitchProfile: noop,
              onNewProfile: noop
            }}
            cookieImport={{
              effectiveProfileId,
              detectedBrowsers,
              detectedBrowsersLoaded,
              onFetchDetectedBrowsers,
              browserSessionImportState: null,
              pageRoute,
              readPageSite: () => 'github.com',
              pickerOpen,
              onPickerOpenChange: setPickerOpen
            }}
            pageActions={{
              onFind: noop,
              onHardReload: noop,
              onOpenDevTools: noop,
              onOpenExternal: noop
            }}
            extensionsSub={null}
            viewportPresetId={null}
            onApplyViewportPreset={noop}
            siteDisplay={null}
            onZoomPage={noop}
            onSetSiteColorScheme={noop}
            onSetSiteFitWidth={noop}
            overflow={overflow}
          />
        )}
      />
    </div>
  )
}

function RemoteToolbarWithDelayedProbe(): React.JSX.Element {
  const [requested, setRequested] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!requested) {
      return
    }
    const event = 'fixture-browser-probe-complete'
    const load = (): void => setLoaded(true)
    window.addEventListener(event, load, { once: true })
    return () => window.removeEventListener(event, load)
  }, [requested])

  return (
    <Toolbar
      detectedBrowsers={loaded ? SEEDED_BROWSERS : []}
      detectedBrowsersLoaded={loaded}
      onFetchDetectedBrowsers={async () => {
        setRequested(true)
        return true
      }}
      pageRoute={{
        kind: 'client-host',
        browserPageId: 'fixture-page',
        environmentId: 'fixture-host',
        hostLabel: 'Example Server'
      }}
    />
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))

async function openMenu(frame: HTMLElement): Promise<void> {
  frame.querySelector('button[aria-label="Browser menu"]')?.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: 'mouse'
    })
  )
  await settle()
}

async function openSub(frame: HTMLElement, label: string): Promise<void> {
  await openMenu(frame)
  const trigger = [
    ...frame.ownerDocument.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')
  ].find((el) => el.textContent?.includes(label))
  trigger?.focus()
  trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await settle()
}

async function openImportPicker(frame: HTMLElement): Promise<void> {
  await openMenu(frame)
  const row = frame.ownerDocument.querySelector<HTMLElement>(
    '[data-contextual-tour-target="browser-import-cookies-control"]'
  )
  row?.click()
  await settle()
}

export const remoteImportPickerDelayedProbe = defineFixture({
  width: 640,
  render: () => <RemoteToolbarWithDelayedProbe />
})

export const menuOpen = defineFixture({
  setup: setupImportExample,
  width: 640,
  render: () => <Toolbar />,
  interact: openMenu
})

export const importPickerOpen = defineFixture({
  width: 640,
  setup: setupImportExample,
  render: () => <Toolbar />,
  interact: openImportPicker
})

export const importPickerProfiles = defineFixture({
  width: 640,
  setup: setupImportExample,
  render: () => <Toolbar detectedBrowsers={[chrome(8)]} />,
  interact: async (frame) => {
    await openImportPicker(frame)
    frame.ownerDocument.querySelector<HTMLButtonElement>('[data-import-row]')?.click()
    await settle()
  }
})

export const importPickerOneProfile = defineFixture({
  width: 640,
  setup: setupImportExample,
  render: () => <Toolbar detectedBrowsers={[chrome(1)]} />,
  interact: openImportPicker
})

export const profileSubOpen = defineFixture({
  width: 640,
  render: () => <Toolbar />,
  interact: (frame) => openSub(frame, 'Profile')
})

export const narrowMenuOpen = defineFixture({
  setup: setupImportExample,
  width: 320,
  render: () => <Toolbar />,
  interact: openMenu
})

export const narrowImportPickerOpen = defineFixture({
  width: 320,
  setup: setupImportExample,
  render: () => <Toolbar />,
  interact: openImportPicker
})

export const narrowProfileSubOpen = defineFixture({
  width: 320,
  render: () => <Toolbar />,
  interact: (frame) => openSub(frame, 'Profile')
})

export const menuOpenLongProfile = defineFixture({
  width: 640,
  render: () => <Toolbar profiles={PROFILES_WITH_LONG} effectiveProfileId={LONG_PROFILE_ID} />,
  interact: openMenu
})

export const narrowMenuOpenLongProfile = defineFixture({
  width: 320,
  render: () => <Toolbar profiles={PROFILES_WITH_LONG} effectiveProfileId={LONG_PROFILE_ID} />,
  interact: openMenu
})

export const profileSubManyProfiles = defineFixture({
  width: 640,
  render: () => <Toolbar profiles={MANY_PROFILES} effectiveProfileId="default" />,
  interact: (frame) => openSub(frame, 'Profile')
})
