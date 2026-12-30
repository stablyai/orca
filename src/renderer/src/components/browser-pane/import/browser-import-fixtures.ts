import type { DetectedImportBrowser } from '@/lib/browser/cookies/browser-data-import-model'
import type { BrowserExtensionInstallPromptRequest } from '#shared/browser/extensions/browser-extension-webstore'

const CHROMIUM_DATA = { passwords: true, cookies: true, history: true, extensions: true }

const CHROME_PROFILES = [
  ['Personal', 'Default', 128, 212, 1000, [0, 1, 2, 3]],
  ['Work', 'Profile 1', 64, 88, 731, [0, 1, 2]],
  ['Side project', 'Profile 2', 6, 9, 57, [0]],
  ['Work', 'Profile 3', 22, 31, 418, [3]],
  [
    'Client research and design review shared with the Lisbon team',
    'Profile 4',
    17,
    40,
    302,
    [1, 2]
  ],
  ['Testing', 'Profile 6', 3, 12, 96, [0]],
  ['Teaching', 'Profile 7', 9, 18, 240, [3]],
  ['Family', 'Profile 9', 35, 52, 664, [2]]
] as const

export function chrome(count: number): DetectedImportBrowser {
  return {
    family: 'chrome',
    label: 'Google Chrome',
    selectedProfile: 'Default',
    profiles: CHROME_PROFILES.slice(0, count).map(([name, directory]) => ({
      name,
      directory,
      available: CHROMIUM_DATA
    }))
  }
}

export const SEEDED_BROWSERS: DetectedImportBrowser[] = [
  chrome(3),
  {
    family: 'brave',
    label: 'Brave',
    selectedProfile: 'Default',
    profiles: [{ name: 'Default', directory: 'Default', available: CHROMIUM_DATA }]
  },
  {
    family: 'firefox',
    label: 'Firefox',
    selectedProfile: 'default-release',
    profiles: [
      {
        name: 'default-release',
        directory: 'default-release',
        available: { passwords: false, cookies: true, history: true, extensions: false }
      }
    ]
  }
]

const EXTENSIONS = ['JSON Viewer', 'Page Ruler', 'Color Picker', 'Tab Notes'].map((name, i) => ({
  id: String.fromCharCode(97 + i).repeat(32),
  name
}))
function previewBrowser(family: string, directory: string) {
  if (family === 'firefox') {
    return { historyCount: 1000, siteCount: 74, passwordCount: 0, extensions: [] }
  }
  if (family === 'brave') {
    return {
      historyCount: 846,
      siteCount: 96,
      passwordCount: 41,
      extensions: [EXTENSIONS[0], EXTENSIONS[3]]
    }
  }
  const [, , passwordCount, siteCount, historyCount, indices] =
    CHROME_PROFILES.find(([, folder]) => folder === directory) ?? CHROME_PROFILES[0]
  return { historyCount, passwordCount, siteCount, extensions: indices.map((i) => EXTENSIONS[i]) }
}

const FOLDER = '/Users/sam/Library/Application Support/Thorium'

export function setupImportExample() {
  let locked = true
  let prompt: ((request: BrowserExtensionInstallPromptRequest) => void) | undefined
  let answer: ((accepted: boolean) => void) | undefined
  Reflect.set(window.api, 'browserPasswords', {
    getStatus: async () => ({ availability: { available: true }, reauthMethod: 'none' })
  })
  window.api.browser.sessionImportCookies = async ({ profileId }) => ({
    ok: true,
    profileId,
    summary: { totalCookies: 1, importedCookies: 1, skippedCookies: 0, domains: ['site.example'] }
  })
  window.api.browser.sessionImportSources = {
    chooseFolder: async (_id, path = FOLDER) => {
      if (!path.includes('Thorium')) {
        return { status: 'unrecognized' }
      }
      const work = {
        id: 'work',
        name: 'Work',
        directoryLabel: 'Profile 1',
        format: 'chromium' as const
      }
      return {
        status: 'selected',
        path,
        browserLabel: 'Thorium',
        profiles: path.endsWith('Profile 1')
          ? [work]
          : [
              { id: 'personal', name: 'Personal', directoryLabel: 'Default', format: 'chromium' },
              work
            ]
      }
    },
    previewFolder: async (id) =>
      id === 'work'
        ? { historyCount: 274, extensions: EXTENSIONS.slice(0, 3) }
        : { historyCount: 1000, extensions: EXTENSIONS.slice(0, 2) },
    previewBrowser: async (family, directory) => previewBrowser(family, directory),
    chooseFile: async (_id, kinds) => ({
      status: 'selected',
      file: {
        id: `export-${kinds[0]}`,
        kind: kinds[0],
        count: kinds[0] === 'passwords' ? 86 : 148,
        name: kinds[0] === 'passwords' ? 'passwords.csv' : 'cookies.json'
      }
    }),
    release: async () => {},
    stop: async () => {
      answer?.(false)
    }
  }
  window.api.browser.onExtensionInstallPrompt = (callback) => {
    prompt = callback
    return () => {
      prompt = undefined
    }
  }
  window.api.browser.respondExtensionInstallPrompt = async ({ accepted }) => {
    answer?.(accepted)
    return true
  }
  window.api.browser.sessionImportDataFromBrowser = async ({
    categories,
    browserFamily,
    browserProfile,
    extensionIds,
    runId
  }) => {
    const result = { ok: true as const, browserFamily, browserLabel: browserFamily }
    const preview = previewBrowser(browserFamily, browserProfile ?? 'Default')
    const sites = browserFamily === 'file' ? 148 : preview.siteCount
    if (categories.extensions && runId && extensionIds) {
      const selected = EXTENSIONS.filter((item) => extensionIds.includes(item.id))
      const accepted = await new Promise<boolean>((resolve) => {
        answer = resolve
        prompt?.({
          requestId: 'example',
          kind: 'install',
          name: 'Extensions',
          permissions: [],
          hostPermissions: [],
          profileLabel: 'Default',
          iconDataUrl: null,
          importReview: {
            runId,
            items: selected.map((item) => {
              const allSites = item === EXTENSIONS[0] || item === EXTENSIONS[3]
              return {
                id: item.id,
                name: item.name,
                permissions: allSites ? [] : ['activeTab'],
                hostPermissions: allSites ? ['<all_urls>'] : []
              }
            })
          }
        })
      })
      return {
        ...result,
        categories: {
          extensions: {
            status: 'success',
            installedCount: accepted ? selected.length : 0,
            alreadyInstalledCount: 0,
            installedNames: [],
            skippedItems: []
          }
        }
      }
    }
    if (categories.history && locked && browserFamily === 'brave') {
      locked = false
      return {
        ...result,
        categories: {
          history: {
            status: 'error',
            importedCount: 0,
            skippedCount: 0,
            error: 'Brave is using this. Quit Brave and try again.'
          }
        }
      }
    }
    return {
      ...result,
      categories: {
        extensions:
          categories.extensions && !runId
            ? {
                status: 'success',
                installedCount: preview.extensions.length,
                alreadyInstalledCount: 0,
                installedNames: preview.extensions.map((entry) => entry.name),
                skippedItems: []
              }
            : undefined,
        passwords: categories.passwords
          ? {
              status: 'success',
              imported: browserFamily === 'file' ? 86 : preview.passwordCount,
              duplicates: 0,
              conflicts: 0,
              invalid: 0,
              undecryptable: 0
            }
          : undefined,
        cookies: categories.cookies
          ? {
              status: 'success',
              importedCookies: sites,
              skippedCookies: 0,
              summary: {
                totalCookies: sites,
                importedCookies: sites,
                skippedCookies: 0,
                domains: Array.from({ length: sites }, (_, n) => `site${n}.example`)
              }
            }
          : undefined,
        history: categories.history
          ? {
              status: 'success',
              importedCount: browserProfile === 'work' ? 274 : preview.historyCount,
              skippedCount: 0
            }
          : undefined
      }
    }
  }
}
