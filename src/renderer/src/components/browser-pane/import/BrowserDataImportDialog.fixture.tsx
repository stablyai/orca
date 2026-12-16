import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BrowserDataImportDialog } from './BrowserDataImportDialog'
import type { DetectedImportBrowser } from './browser-data-import-model'

const SEEDED_BROWSERS: DetectedImportBrowser[] = [
  {
    family: 'chrome',
    label: 'Google Chrome',
    profiles: [
      { name: 'Person 1', directory: 'Default', account: 'alex@example.com' },
      { name: 'Work', directory: 'Profile 1', account: 'alex@acme.dev' }
    ],
    selectedProfile: 'Default'
  },
  {
    family: 'firefox',
    label: 'Firefox',
    profiles: [{ name: 'default-release', directory: 'default-release' }],
    selectedProfile: 'default-release'
  }
]

export const configure = defineFixture({
  width: 560,
  render: () => (
    <BrowserDataImportDialog
      open
      onOpenChange={() => {}}
      profileId="default"
      detectedBrowsers={SEEDED_BROWSERS}
    />
  )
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
  interact: async (frame) => {
    const importBtn = [...frame.ownerDocument.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Import'
    )
    importBtn?.click()
    for (let i = 0; i < 20; i += 1) {
      if (frame.ownerDocument.body.textContent?.includes('Import complete')) {
        break
      }
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
})

export const ardiaCookieFiles = defineFixture({
  width: 560,
  setup: () => {
    window.api.browser.listArdiaFileImportProfiles = async () => [
      { id: 'work', name: 'Work' },
      { id: 'personal', name: 'Personal' }
    ]
  },
  render: () => (
    <BrowserDataImportDialog
      open
      onOpenChange={() => {}}
      profileId="default"
      destinationRoute={{ kind: 'local' }}
      detectedBrowsers={SEEDED_BROWSERS}
    />
  ),
  interact: async (frame) => {
    const doc = frame.ownerDocument
    for (let i = 0; i < 30; i++) {
      const trigger = doc.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
      if (trigger) {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        return
      }
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
})
