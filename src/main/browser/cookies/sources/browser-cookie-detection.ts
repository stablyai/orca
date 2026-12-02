import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieImportSelection,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  discoverChromiumProfiles,
  discoverFirefoxProfiles,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser,
  type FirefoxProfileFolder
} from './browser-cookie-source-profiles'

const FIREFOX_PROBE_BATCH_SIZE = 8

async function hasRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

export async function detectFirefox(options?: {
  requireCookies?: boolean
}): Promise<DetectedBrowser | null> {
  const folders = await discoverFirefoxProfiles()
  if (folders.length === 0) {
    return null
  }
  const requireCookies = options?.requireCookies !== false
  const eligible: { profile: FirefoxProfileFolder; cookiesPath: string | null }[] = []

  // Keep only folders with Firefox cookies or history, probing in bounded batches.
  for (let offset = 0; offset < folders.length; offset += FIREFOX_PROBE_BATCH_SIZE) {
    const batch = folders.slice(offset, offset + FIREFOX_PROBE_BATCH_SIZE)
    const checks = await Promise.all(
      batch.map(async (profile) => {
        const cookiesPath = join(profile.folder, 'cookies.sqlite')
        if (await hasRegularFile(cookiesPath)) {
          return { profile, cookiesPath }
        }
        if (await hasRegularFile(join(profile.folder, 'places.sqlite'))) {
          return { profile, cookiesPath: null }
        }
        return null
      })
    )
    for (const entry of checks) {
      if (entry !== null) {
        eligible.push(entry)
      }
    }
  }

  const withCookies = eligible.find((entry) => entry.cookiesPath !== null)
  const selected = withCookies ?? (requireCookies ? undefined : eligible[0])
  if (!selected) {
    return null
  }

  return {
    family: 'firefox',
    label: 'Firefox',
    cookiesPath: selected.cookiesPath ?? join(selected.profile.folder, 'cookies.sqlite'),
    profiles: eligible.map(({ profile: { name, directory } }) => ({ name, directory })),
    selectedProfile: selected.profile.directory,
    profileFolders: new Map(
      eligible.map(({ profile: { directory, folder } }) => [directory, folder])
    )
  }
}

export async function detectSafari(): Promise<DetectedBrowser | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  const home = process.env.HOME ?? ''
  // Sandboxed Safari writes only the container file; ~/Library/Cookies is the pre-sandbox or shared app store.
  const candidates = [
    join(
      home,
      'Library',
      'Containers',
      'com.apple.Safari',
      'Data',
      'Library',
      'Cookies',
      'Cookies.binarycookies'
    ),
    join(home, 'Library', 'Cookies', 'Cookies.binarycookies')
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return {
        family: 'safari',
        label: 'Safari',
        cookiesPath: candidate,
        profiles: [{ name: 'Default', directory: 'Default' }],
        selectedProfile: 'Default'
      }
    } catch {
      /* try next candidate */
    }
  }
  return null
}

async function resolveChromiumCookiesPathAsync(profileDir: string): Promise<string | null> {
  for (const candidate of [join(profileDir, 'Network', 'Cookies'), join(profileDir, 'Cookies')]) {
    try {
      await access(candidate)
      return candidate
    } catch {
      /* try next candidate */
    }
  }
  return null
}

async function hasAnyFileAsync(dir: string, fileNames: readonly string[]): Promise<boolean> {
  for (const fileName of fileNames) {
    try {
      await access(join(dir, fileName))
      return true
    } catch {
      /* try next candidate */
    }
  }
  return false
}

function pickPreferredEntry<T extends { profile: { directory: string } }>(
  entries: readonly T[],
  preferredDirectories: readonly string[]
): T {
  for (const dir of preferredDirectories) {
    const match = entries.find((entry) => entry.profile.directory === dir)
    if (match) {
      return match
    }
  }
  return entries[0]
}

async function detectChromiumBrowser(
  browser: (typeof CHROMIUM_BROWSERS)[number],
  options?: { requireCookies?: boolean }
): Promise<DetectedBrowser | null> {
  const root = await browserRootPath(browser)
  if (!root) {
    return null
  }
  const requireCookies = options?.requireCookies !== false
  const {
    profiles: candidates,
    preferredDirectories,
    fromLocalState
  } = discoverChromiumProfiles(root)
  const probed = await Promise.all(
    candidates.map(async (profile) => {
      const profileDir = join(root, profile.directory)
      const [cookiesPath, hasLoginData, hasOtherData] = await Promise.all([
        resolveChromiumCookiesPathAsync(profileDir),
        hasAnyFileAsync(profileDir, ['Login Data', 'Login Data For Account']),
        requireCookies
          ? Promise.resolve(false)
          : hasAnyFileAsync(profileDir, ['History', 'Preferences', 'Secure Preferences'])
      ])
      return { profile, cookiesPath, hasLoginData, hasOtherData }
    })
  )
  const withCookies = probed.filter(
    (
      entry
    ): entry is {
      profile: (typeof candidates)[number]
      cookiesPath: string
      hasLoginData: boolean
      hasOtherData: boolean
    } => entry.cookiesPath !== null
  )
  const eligibleEntries = probed.filter(
    (entry) => entry.cookiesPath !== null || entry.hasLoginData || entry.hasOtherData
  )
  if (requireCookies ? withCookies.length === 0 : eligibleEntries.length === 0) {
    return null
  }
  const defaultEntry = pickPreferredEntry(
    withCookies.length > 0 ? withCookies : eligibleEntries,
    preferredDirectories
  )
  return {
    family: browser.family,
    label: browser.label,
    keychainService: browser.keychainService,
    keychainAccount: browser.keychainAccount,
    cookiesPath:
      defaultEntry.cookiesPath ?? join(root, defaultEntry.profile.directory, 'Network', 'Cookies'),
    profiles: eligibleEntries.map((entry) => entry.profile),
    profilesFromLocalState: fromLocalState,
    selectedProfile: defaultEntry.profile.directory,
    rootPath: root
  }
}

export async function detectInstalledBrowserByFamily(
  family: string,
  options?: { requireCookies?: boolean }
): Promise<DetectedBrowser | null> {
  if (family === 'firefox') {
    return detectFirefox(options)
  }
  if (family === 'safari') {
    return detectSafari()
  }
  const chromium = CHROMIUM_BROWSERS.find((browser) => browser.family === family)
  return chromium ? detectChromiumBrowser(chromium, options) : null
}

export async function detectInstalledBrowsers(): Promise<DetectedBrowser[]> {
  const detected: DetectedBrowser[] = []
  for (const browser of CHROMIUM_BROWSERS) {
    const found = await detectChromiumBrowser(browser)
    if (found) {
      detected.push(found)
    }
  }

  const firefox = await detectFirefox()
  if (firefox) {
    detected.push(firefox)
  }

  const safari = await detectSafari()
  if (safari) {
    detected.push(safari)
  }

  return detected
}

export type BrowserImportProfile = {
  browserFamily: string
  browserProfile?: string
  refresh?: true
}

export function resolveBrowserImportSelection(
  selection: BrowserCookieImportSelection,
  previous: BrowserSessionProfileSource | null | undefined
): BrowserImportProfile | BrowserCookieImportFailure {
  if ('refreshSourceId' in selection) {
    const saved = previous?.browserFamily === 'chrome' ? previous.chromeProfile : undefined
    if (
      !saved?.id ||
      saved.id !== selection.refreshSourceId ||
      !isSafeBrowserProfileDirectory(saved.directory)
    ) {
      return browserCookieImportFailure('savedChromeProfileUnavailable')
    }
    return { browserFamily: 'chrome', browserProfile: saved.directory, refresh: true }
  }
  if (selection.browserProfile && !isSafeBrowserProfileDirectory(selection.browserProfile)) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }
  if (!selection.browserFamily) {
    return browserCookieImportFailure('browserNotFound')
  }
  return selection
}

export async function selectBrowserProfile(
  browser: DetectedBrowser,
  profileDirectory: string,
  options?: { requireCookies?: boolean }
): Promise<DetectedBrowser | null> {
  if (!isSafeBrowserProfileDirectory(profileDirectory)) {
    return null
  }
  const requireCookies = options?.requireCookies !== false
  if (browser.family === 'firefox') {
    const folder = browser.profileFolders?.get(profileDirectory)
    if (!folder) {
      return null
    }
    const cookiesPath = join(folder, 'cookies.sqlite')
    if (requireCookies) {
      try {
        if (!(await stat(cookiesPath)).isFile()) {
          return null
        }
      } catch {
        return null
      }
    }
    return { ...browser, cookiesPath, selectedProfile: profileDirectory }
  }

  const browserDef = CHROMIUM_BROWSERS.find((b) => b.family === browser.family)
  if (!browserDef) {
    return null
  }
  const root = browser.rootPath ?? (await browserRootPath(browserDef))
  if (!root) {
    return null
  }
  const profileDir = join(root, profileDirectory)
  const cookiesPath = await resolveChromiumCookiesPathAsync(profileDir)
  if (!cookiesPath) {
    if (requireCookies) {
      return null
    }
    try {
      if (!(await stat(profileDir)).isDirectory()) {
        return null
      }
    } catch {
      return null
    }
  }
  return {
    ...browser,
    cookiesPath: cookiesPath ?? join(profileDir, 'Network', 'Cookies'),
    selectedProfile: profileDirectory
  }
}
