import { access, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { firefoxFolderLabels } from '#shared/browser/import/firefox-profile-labels'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  discoverChromiumProfiles,
  discoverFirefoxProfiles,
  isSafeBrowserProfileDirectory,
  type BrowserProfile,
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

export type BrowserPickerOptions = {
  requireCookies?: boolean
  cookiesOnly?: boolean
}

export async function detectFirefox(
  options?: BrowserPickerOptions,
  directory?: string
): Promise<DetectedBrowser | null> {
  return selectFirefox(await scanFirefox(directory), options)
}

export type FirefoxScan = { browser: DetectedBrowser; hasCookies: boolean } | null

export function selectFirefox(
  scan: FirefoxScan,
  options?: BrowserPickerOptions
): DetectedBrowser | null {
  if (!scan || (options?.cookiesOnly && !scan.hasCookies)) {
    return null
  }
  if (options?.requireCookies === false) {
    return scan.browser
  }
  if (!scan.hasCookies) {
    return null
  }
  return {
    ...scan.browser,
    profiles: scan.browser.profiles.map(({ name, directory }) => ({ name, directory }))
  }
}

export async function scanFirefox(directory?: string): Promise<FirefoxScan> {
  const discovered = await discoverFirefoxProfiles()
  const folders =
    directory === undefined ? discovered : discovered.filter((p) => p.directory === directory)
  if (folders.length === 0) {
    return null
  }
  const eligible: {
    profile: FirefoxProfileFolder
    cookiesPath: string | null
    hasHistory: boolean
  }[] = []

  // Keep only folders with Firefox cookies or history, probing in bounded batches.
  for (let offset = 0; offset < folders.length; offset += FIREFOX_PROBE_BATCH_SIZE) {
    const batch = folders.slice(offset, offset + FIREFOX_PROBE_BATCH_SIZE)
    const checks = await Promise.all(
      batch.map(async (profile) => {
        const cookiesPath = join(profile.folder, 'cookies.sqlite')
        const [hasCookies, hasHistory] = await Promise.all([
          hasRegularFile(cookiesPath),
          hasRegularFile(join(profile.folder, 'places.sqlite'))
        ])
        return hasCookies || hasHistory
          ? { profile, cookiesPath: hasCookies ? cookiesPath : null, hasHistory }
          : null
      })
    )
    for (const entry of checks) {
      if (entry !== null) {
        eligible.push(entry)
      }
    }
  }

  const withCookies = eligible.find((entry) => entry.cookiesPath !== null)
  const selected = withCookies ?? eligible[0]
  if (!selected) {
    return null
  }

  const labels = firefoxFolderLabels(eligible.map(({ profile }) => basename(profile.folder)))
  return {
    hasCookies: withCookies !== undefined,
    browser: {
      family: 'firefox',
      label: 'Firefox',
      cookiesPath: selected.cookiesPath ?? join(selected.profile.folder, 'cookies.sqlite'),
      profiles: eligible.map(({ profile: { name, directory }, cookiesPath, hasHistory }, i) => ({
        name,
        directory,
        ...(labels[i] && labels[i] !== directory ? { directoryLabel: labels[i] } : {}),
        available: {
          passwords: false,
          cookies: Boolean(cookiesPath),
          history: hasHistory,
          extensions: false
        }
      })),
      selectedProfile: selected.profile.directory,
      profileFolders: new Map(
        eligible.map(({ profile: { directory, folder } }) => [directory, folder])
      )
    }
  }
}

export async function detectSafari(
  options?: BrowserPickerOptions
): Promise<DetectedBrowser | null> {
  if (process.platform !== 'darwin' || !process.env.HOME) {
    return null
  }
  const home = process.env.HOME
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
  let cookiesPath: string | undefined
  for (const path of candidates) {
    if (await hasRegularFile(path)) {
      cookiesPath = path
      break
    }
  }
  const history =
    options?.requireCookies === false &&
    !options.cookiesOnly &&
    (await hasRegularFile(join(home, 'Library', 'Safari', 'History.db')))
  if (!cookiesPath && !history) {
    return null
  }
  const available = { passwords: false, cookies: Boolean(cookiesPath), history, extensions: false }
  return {
    family: 'safari',
    label: 'Safari',
    cookiesPath: cookiesPath ?? candidates[0],
    profiles: [
      {
        name: 'Default',
        directory: 'Default',
        ...(options?.requireCookies === false ? { available } : {})
      }
    ],
    selectedProfile: 'Default'
  }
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

export type BrowserDetectionOptions = BrowserPickerOptions & {
  profileDirectory?: string
  allowProfileFallback?: boolean
}

export async function detectChromiumBrowser(
  browser: (typeof CHROMIUM_BROWSERS)[number],
  options?: BrowserDetectionOptions
): Promise<DetectedBrowser | null> {
  const root = await browserRootPath(browser)
  if (!root) {
    return null
  }
  const requireCookies = options?.requireCookies !== false
  const cookiesOnly = options?.cookiesOnly === true
  const includeOtherData = !requireCookies && !cookiesOnly
  const {
    profiles: candidates,
    preferredDirectories,
    privacyDenied
  } = await discoverChromiumProfiles(root)
  const probe = async (profile: BrowserProfile) => {
    const profileDir = join(root, profile.directory)
    const [cookiesPath, passwords, history, extensions] = await Promise.all([
      resolveChromiumCookiesPathAsync(profileDir),
      !cookiesOnly && hasAnyFileAsync(profileDir, ['Login Data', 'Login Data For Account']),
      includeOtherData && hasRegularFile(join(profileDir, 'History')),
      includeOtherData && hasAnyFileAsync(profileDir, ['Preferences', 'Secure Preferences'])
    ])
    const available = { cookies: Boolean(cookiesPath), passwords, history, extensions }
    return { profile, cookiesPath, available }
  }

  // Preview needs only the requested profile. Imports still distinguish missing profiles and browsers.
  const requested = options?.profileDirectory
    ? candidates.find((profile) => profile.directory === options.profileDirectory)
    : undefined
  const selected = requested ? await probe(requested) : null
  const eligible =
    selected &&
    (requireCookies ? selected.available.cookies : Object.values(selected.available).some(Boolean))
  if (!eligible && options?.allowProfileFallback === false) {
    return null
  }
  const probed = eligible
    ? [selected]
    : await mapWithConcurrency(candidates, 8, (profile) =>
        profile === selected?.profile ? Promise.resolve(selected) : probe(profile)
      )
  const withCookies = probed.filter((entry) => entry.available.cookies)
  const eligibleEntries = probed.filter((entry) => Object.values(entry.available).some(Boolean))
  if (requireCookies ? withCookies.length === 0 : eligibleEntries.length === 0) {
    // Still offered, so choosing it says what macOS needs; left out, it would look uninstalled.
    return privacyDenied
      ? {
          family: browser.family,
          label: browser.label,
          cookiesPath: join(root, candidates[0].directory, 'Cookies'),
          profiles: requireCookies
            ? candidates
            : candidates.map((profile) => ({
                ...profile,
                available: { cookies: true, passwords: true, history: true, extensions: true }
              })),
          selectedProfile: candidates[0].directory,
          privacyDenied
        }
      : null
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
    profiles: eligibleEntries.map(({ profile, available }) =>
      requireCookies ? profile : { ...profile, available }
    ),
    selectedProfile: defaultEntry.profile.directory,
    rootPath: root
  }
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
