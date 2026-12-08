import { useMemo, useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ArtifactPublishButton } from '../../../artifacts/ArtifactPublishButton'
import type { BrowserPageSiteDisplaySource } from '../toolbar/browser-page-site-display-source'
import BrowserAddressBar from './BrowserAddressBar'
import { BrowserOpenSourceFileButton, BrowserPageStateChips } from './browser-address-chips'

function AddressBar(): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <BrowserAddressBar
      pageId="address-icons"
      value="file:///workspace/report.html"
      inputRef={inputRef}
      onChange={() => {}}
      onSubmit={() => {}}
      onNavigate={() => {}}
      trailing={
        <>
          <BrowserOpenSourceFileButton onOpen={() => {}} />
          <ArtifactPublishButton
            sourceKey="/workspace/report.html"
            size="icon-xs"
            variant="muted-field-icon"
            createRequest={async () => {
              throw new Error('Preview only')
            }}
          />
        </>
      }
    />
  )
}

function FitWidthAddressBar(): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const siteDisplaySource = useMemo<BrowserPageSiteDisplaySource>(
    () => ({
      read: async () => ({
        site: 'example.com',
        zoomLevel: 0,
        siteHasZoom: false,
        colorScheme: null,
        fitWidth: true
      }),
      zoom: async () => null,
      setColorScheme: async () => null,
      setFitWidth: async () => null
    }),
    []
  )
  return (
    <BrowserAddressBar
      pageId="fit-width-chip"
      value="https://example.com/dashboard"
      inputRef={inputRef}
      onChange={() => {}}
      onSubmit={() => {}}
      onNavigate={() => {}}
      trailing={
        <BrowserPageStateChips
          browserPageId="fit-width-chip"
          siteDisplaySource={siteDisplaySource}
          url="https://example.com/dashboard"
          viewportPresetId={null}
          onApplyViewportPreset={() => {}}
          isActive
        />
      }
    />
  )
}

export const addressIcons = defineFixture({ width: 560, render: () => <AddressBar /> })
export const fitWidthChip = defineFixture({ width: 560, render: () => <FitWidthAddressBar /> })
