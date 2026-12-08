import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import BrowserAddressBar from '../address-bar/BrowserAddressBar'
import { BrowserChromeToolbar } from '../toolbar/browser-chrome-toolbar'
import { BrowserPasskeyRequestBanner } from './BrowserPasskeyRequestBanner'

const noop = (): void => {}

function BrowserPaneWithPasskeyBanner({
  origin = 'https://github.com',
  address = 'github.com/login',
  isMac = true,
  canOpenExternal = true
}: {
  origin?: string
  address?: string
  isMac?: boolean
  canOpenExternal?: boolean
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="bg-background">
      <BrowserChromeToolbar
        closeTabOwner={{ worktreeId: 'fixture', browserPageId: 'fixture-page' }}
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
      <BrowserPasskeyRequestBanner
        origin={origin}
        isMac={isMac}
        onCancelPasskey={noop}
        onOpenExternal={canOpenExternal ? noop : null}
        onDismiss={noop}
      />
      <div className="flex h-36 flex-col items-center justify-center gap-2 bg-muted/25 px-6 text-center">
        <div className="text-sm font-medium text-foreground">Sign in to GitHub</div>
        <div className="text-xs text-muted-foreground">Waiting for passkey authentication…</div>
      </div>
    </div>
  )
}

export const macWide = defineFixture({
  width: 760,
  render: () => <BrowserPaneWithPasskeyBanner />
})

export const macSplit = defineFixture({
  width: 520,
  render: () => <BrowserPaneWithPasskeyBanner />
})

export const macNarrow = defineFixture({
  width: 360,
  render: () => <BrowserPaneWithPasskeyBanner />
})

export const linuxWide = defineFixture({
  width: 760,
  render: () => <BrowserPaneWithPasskeyBanner isMac={false} />
})

export const noExternalUrl = defineFixture({
  width: 640,
  render: () => <BrowserPaneWithPasskeyBanner canOpenExternal={false} />
})
