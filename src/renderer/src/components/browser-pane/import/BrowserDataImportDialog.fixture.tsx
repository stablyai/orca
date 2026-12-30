import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BrowserDataImportDialog } from './BrowserDataImportDialog'
import type { DetectedImportBrowser } from '@/lib/browser/cookies/browser-data-import-model'
import { SEEDED_BROWSERS, setupImportExample } from './browser-import-fixtures'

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
export const completeWithErrors = defineFixture({
  width: 560,
  setup: () => {
    window.api.browser.sessionImportDataFromBrowser = async () => ({
      ok: true,
      browserFamily: 'chrome',
      browserLabel: 'Google Chrome',
      profileLabel: 'Person 1',
      categories: {
        passwords: {
          status: 'error',
          imported: 0,
          duplicates: 0,
          conflicts: 0,
          invalid: 0,
          undecryptable: 0,
          error: "Passwords couldn't be imported"
        },
        cookies: {
          status: 'success',
          importedCookies: 184,
          skippedCookies: 6
        },
        history: {
          status: 'error',
          importedCount: 0,
          skippedCount: 0,
          error: 'Make sure Google Chrome is fully closed'
        },
        extensions: {
          status: 'warning',
          installedCount: 2,
          alreadyInstalledCount: 1,
          installedNames: ['1Password', 'Dark Reader'],
          skippedItems: [
            {
              id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              name: 'Local Devtools Helper',
              reason: 'Only Chrome Web Store extensions can be imported'
            },
            {
              id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              name: 'Legacy JSON Viewer',
              reason: 'Manifest V2 extensions are no longer supported'
            }
          ]
        }
      }
    })
  },
  render: () => (
    <BrowserDataImportDialog
      open
      onOpenChange={() => {}}
      profileId="default"
      detectedBrowsers={SEEDED_BROWSERS}
      initialCategories={{ passwords: true, cookies: true, history: true, extensions: true }}
    />
  ),
  interact: steps('Import')
})
