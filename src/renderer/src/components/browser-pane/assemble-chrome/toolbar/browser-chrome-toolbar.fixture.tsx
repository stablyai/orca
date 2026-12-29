import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import BrowserAddressBar from '../address-bar/BrowserAddressBar'
import { DocPreviewOverflowMenu } from '../../workspace-doc/doc-preview-overflow-menu'
import { BrowserChromeToolbar } from './browser-chrome-toolbar'
import type { GrabIntent } from '../../../../../../shared/browser/element-grab/browser-grab-types'

const noop = (): void => {}
const defaultOpenExternal = { onOpen: noop }

function Toolbar({
  annotationCount = 0,
  activeIntent = null,
  drawing = false,
  url = 'http://localhost:5173/panes',
  openExternal = defaultOpenExternal
}: {
  annotationCount?: number
  activeIntent?: GrabIntent | null
  drawing?: boolean
  url?: string
  openExternal?: { onOpen: (() => void) | null } | null
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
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
          value={url}
          inputRef={inputRef}
          onChange={noop}
          onSubmit={noop}
          onNavigate={noop}
        />
      }
      elementTools={{
        activeIntent,
        onStartIntent: noop,
        disabled: false,
        grabShortcutLabel: '⌘C',
        annotateShortcutLabel: '⇧⌘C',
        annotationCount
      }}
      markup={{ active: drawing, disabled: false, onToggle: noop, canShowDiscoveryHint: false }}
      notes={{ onCopyAll: noop, onClear: noop }}
      openExternal={openExternal}
      overflowMenu={(overflow) => (
        <DocPreviewOverflowMenu
          previewId="fixture-preview"
          onReload={noop}
          onHardReload={noop}
          onOpenSource={noop}
          onOpenExternally={noop}
          onCopyPath={noop}
          onCopyRelativePath={noop}
          overflow={overflow}
        />
      )}
    />
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))

export const idle = defineFixture({ width: 640, render: () => <Toolbar /> })

export const openExternalDisabled = defineFixture({
  width: 640,
  render: () => <Toolbar url="about:blank" openExternal={{ onOpen: null }} />
})

export const localFileOpenExternal = defineFixture({
  width: 640,
  render: () => (
    <Toolbar
      url="file:///D:/Desktop/demos/fliggy-fusion-v5/index.html"
      openExternal={defaultOpenExternal}
    />
  )
})

export const withNotes = defineFixture({
  width: 640,
  render: () => <Toolbar annotationCount={3} />
})

export const annotating = defineFixture({
  width: 640,
  render: () => <Toolbar annotationCount={3} activeIntent="annotate" />
})

export const drawing = defineFixture({ width: 640, render: () => <Toolbar drawing /> })

export const addressFocused = defineFixture({
  width: 640,
  render: () => <Toolbar annotationCount={3} />,
  interact: async (frame) => {
    frame.querySelector<HTMLInputElement>('[data-orca-browser-address-bar="true"]')?.focus()
    await settle()
  }
})

export const annotateMenu = defineFixture({
  width: 640,
  render: () => <Toolbar annotationCount={3} />,
  interact: async (frame) => {
    frame
      .querySelector('button[data-browser-annotate-button]')
      ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await settle()
  }
})

export const overflowMenu = defineFixture({
  width: 640,
  render: () => <Toolbar annotationCount={3} />,
  interact: async (frame) => {
    frame.querySelector('button[aria-label="Preview options"]')?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: 'mouse'
      })
    )
    await settle()
  }
})

export const narrowThreeGroup = defineFixture({
  width: 320,
  render: () => <Toolbar />
})

export const veryNarrow = defineFixture({
  width: 240,
  render: () => <Toolbar />
})
