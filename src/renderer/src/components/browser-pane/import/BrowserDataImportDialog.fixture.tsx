import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BrowserDataImportSteps as BrowserDataImportDialog } from './BrowserDataImportSteps'
import type { DetectedImportBrowser } from '@/lib/browser/cookies/browser-data-import-model'
import { SEEDED_BROWSERS, chrome, setupImportExample } from './browser-import-fixtures'

function Example({ browsers = SEEDED_BROWSERS }: { browsers?: DetectedImportBrowser[] }) {
  const [open, setOpen] = useState(true)
  return (
    <BrowserDataImportDialog
      open={open}
      onOpenChange={setOpen}
      profileId="default"
      detectedBrowsers={browsers}
      detectedBrowsersLoaded
      onFetchDetectedBrowsers={() => {}}
    />
  )
}

function steps(...labels: string[]) {
  return async (frame: HTMLElement) => {
    for (const label of labels) {
      const buttons = () => Array.from(frame.ownerDocument.querySelectorAll('button'))
      const match = () =>
        buttons().find((button) => button.textContent?.trim().startsWith(label) && !button.disabled)
      for (let i = 0; i < 12 && !match(); i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      const button = match()
      if (!button) {
        throw new Error(`Missing import action ${label}`)
      }
      button.click()
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
}

export const configure = defineFixture({
  setup: setupImportExample,
  width: 560,
  render: () => <Example />
})
export const configureRemoteHost = defineFixture({
  width: 560,
  render: () => (
    <BrowserDataImportDialog
      open
      onOpenChange={() => {}}
      profileId="default"
      detectedBrowsers={SEEDED_BROWSERS}
      destinationRoute={{
        kind: 'remote-runtime',
        hostLabel: 'build-server',
        environmentId: 'fixture-environment'
      }}
    />
  )
})
export const searchFailed = defineFixture({
  setup: setupImportExample,
  width: 560,
  store: { fetchDetectedBrowsers: async () => {} },
  render: () => <BrowserDataImportDialog open onOpenChange={() => {}} profileId="default" />
})
export const noBrowsers = defineFixture({ ...configure, render: () => <Example browsers={[]} /> })
export const chromeProfiles = defineFixture({ ...configure, interact: steps('Google Chrome') })
export const manyProfiles = defineFixture({
  ...chromeProfiles,
  render: () => <Example browsers={[chrome(8), ...SEEDED_BROWSERS.slice(1)]} />
})
export const chromeReview = defineFixture({
  ...configure,
  interact: steps('Google Chrome', 'Work')
})
export const chooseFolder = defineFixture({ ...configure, interact: steps('Another browser') })
export const chooseProfile = defineFixture({
  ...configure,
  interact: steps('Another browser', 'Browse')
})
export const folderPreview = defineFixture({
  ...configure,
  interact: steps('Another browser', 'Browse', 'Work')
})
export const fromFile = defineFixture({ ...configure, interact: steps('Exported file') })
export const completeWithErrors = defineFixture({
  ...configure,
  interact: steps('Brave', 'Import')
})
