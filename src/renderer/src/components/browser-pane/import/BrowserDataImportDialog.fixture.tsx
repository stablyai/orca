import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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

function remoteFixture(machine: 'client' | 'remote', detectedBrowsers: DetectedImportBrowser[]) {
  const environmentId = 'fixture-environment'
  const hostLabel = 'build-server'
  return defineFixture({
    width: 560,
    setup: () => replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1 }]),
    store: {
      fetchDetectedBrowsers: async () => ({
        detectedBrowsers,
        detectedBrowsersHost: { machine, hostLabel, environmentId, pairingRevision: 1 }
      })
    },
    render: () => (
      <BrowserDataImportDialog
        open
        onOpenChange={() => {}}
        profileId="default"
        destinationRoute={{ kind: 'remote-runtime', hostLabel, environmentId }}
      />
    )
  })
}

export const configureRemoteHost = remoteFixture('remote', SEEDED_BROWSERS)
export const configureClientHost = remoteFixture('client', SEEDED_BROWSERS)
export const emptyRemoteHost = remoteFixture('remote', [])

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
