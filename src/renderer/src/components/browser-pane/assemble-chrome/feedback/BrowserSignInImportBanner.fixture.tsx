import { useRef } from 'react'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import BrowserAddressBar from '../address-bar/BrowserAddressBar'
import { BrowserChromeToolbar } from '../toolbar/browser-chrome-toolbar'
import { CookiesImportedBanner } from './browser-page-chrome-banners'
import {
  BrowserSignInImportBanner,
  type BrowserSignInImportBannerPhase
} from './BrowserSignInImportBanner'

const noop = (): void => {}

const OFFER = {
  offerId: 'fixture-offer',
  site: 'github.com',
  source: {
    browserFamily: 'chrome',
    browserLabel: 'Google Chrome',
    profileDirectory: 'Profile 1',
    profileName: 'Work'
  }
}

function Pane({
  address,
  children
}: {
  address: string
  children: React.ReactNode
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="bg-background">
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
            value={address}
            inputRef={inputRef}
            onChange={noop}
            onSubmit={noop}
            onNavigate={noop}
          />
        }
        elementTools={null}
        markup={{ active: false, disabled: false, onToggle: noop, canShowDiscoveryHint: false }}
        overflowMenu={() => null}
      />
      {children}
      <div className="flex h-28 items-center justify-center bg-muted/25 text-sm font-medium text-foreground">
        Sign in to GitHub
      </div>
    </div>
  )
}

function Offer({ phase }: { phase: BrowserSignInImportBannerPhase }): React.JSX.Element {
  return (
    <Pane address="github.com/login">
      <BrowserSignInImportBanner
        offer={OFFER}
        phase={phase}
        onImport={noop}
        onNever={noop}
        onDismiss={noop}
      />
    </Pane>
  )
}

export const offer = defineFixture({
  width: 760,
  render: () => <Offer phase={{ kind: 'offer' }} />
})

export const compact = defineFixture({
  width: 480,
  render: () => <Offer phase={{ kind: 'offer' }} />
})

export const importing = defineFixture({
  width: 760,
  render: () => <Offer phase={{ kind: 'importing', showSpinner: true }} />
})

export const failed = defineFixture({
  width: 760,
  render: () => (
    <Offer
      phase={{
        kind: 'failed',
        reason:
          'Could not read cookies from Chrome. Make sure Chrome is fully closed and try again.'
      }}
    />
  )
})

export const narrow = defineFixture({
  width: 360,
  render: () => <Offer phase={{ kind: 'offer' }} />
})

// A failed import quotes the profile database or diagnostic log path; it must wrap inside the banner.
export const failedLongPath = defineFixture({
  width: 420,
  store: { settings: { ...getDefaultSettings('/home/fixture'), uiLanguage: 'en' } },
  render: () => (
    <Offer
      phase={{
        kind: 'failed',
        reason:
          'Could not read the browser profile: ENOENT: no such file or directory, open /home/alex/.config/google-chrome/Default/LoginDataForProfileBackupDiagnosticsAndRecoverySnapshot.sqlite'
      }}
    />
  )
})

export const done = defineFixture({
  width: 760,
  render: () => (
    <Pane address="github.com">
      <CookiesImportedBanner
        count={14}
        fromSignIn={{ site: 'github.com', browserLabel: 'Chrome' }}
        onReloadPage={noop}
        onDismiss={noop}
      />
    </Pane>
  )
})
