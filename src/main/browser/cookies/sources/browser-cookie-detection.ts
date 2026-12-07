import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  discoverProfiles,
  detectFirefox,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from './browser-cookie-source-profiles'

export async function detectSafari(): Promise<DetectedBrowser | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  const home = process.env.HOME ?? ''
  const candidates = [
    join(home, 'Library', 'Cookies', 'Cookies.binarycookies'),
    join(
      home,
      'Library',
      'Containers',
      'com.apple.Safari',
      'Data',
      'Library',
      'Cookies',
      'Cookies.binarycookies'
    )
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

async function hasChromiumLoginDataAsync(profileDir: string): Promise<boolean> {
  for (const fileName of ['Login Data', 'Login Data For Account']) {
    try {
      await access(join(profileDir, fileName))
      return true
    } catch {
      /* try next candidate */
    }
  }
  return false
}

async function detectChromiumBrowser(
  browser: (typeof CHROMIUM_BROWSERS)[number]
): Promise<DetectedBrowser | null> {
  const root = browserRootPath(browser)
  if (!root) {
    return null
  }
  const candidates = discoverProfiles(root)
  const probed = await Promise.all(
    candidates.map(async (profile) => {
      const profileDir = join(root, profile.directory)
      const [cookiesPath, hasLoginData] = await Promise.all([
        resolveChromiumCookiesPathAsync(profileDir),
        hasChromiumLoginDataAsync(profileDir)
      ])
      return { profile, cookiesPath, hasLoginData }
    })
  )
  const withCookies = probed.filter(
    (
      entry
    ): entry is {
      profile: (typeof candidates)[number]
      cookiesPath: string
      hasLoginData: boolean
    } => entry.cookiesPath !== null
  )
  if (withCookies.length === 0) {
    return null
  }
  // Keep password-only profiles visible for password import while defaulting cookies to one with a Cookies DB.
  const eligibleProfiles = probed
    .filter((entry) => entry.cookiesPath !== null || entry.hasLoginData)
    .map((entry) => entry.profile)
  return {
    family: browser.family,
    label: browser.label,
    keychainService: browser.keychainService,
    keychainAccount: browser.keychainAccount,
    cookiesPath: withCookies[0].cookiesPath,
    profiles: eligibleProfiles,
    selectedProfile: withCookies[0].profile.directory
  }
}

export async function detectInstalledBrowserByFamily(
  family: string
): Promise<DetectedBrowser | null> {
  if (family === 'firefox') {
    return detectFirefox()
  }
  if (family === 'safari') {
    return detectSafari()
  }
  const chromium = CHROMIUM_BROWSERS.find((browser) => browser.family === family)
  return chromium ? detectChromiumBrowser(chromium) : null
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

export async function selectBrowserProfile(
  browser: DetectedBrowser,
  profileDirectory: string
): Promise<DetectedBrowser | null> {
  if (!isSafeBrowserProfileDirectory(profileDirectory)) {
    return null
  }
  if (browser.family === 'firefox') {
    const folder = browser.profileFolders?.get(profileDirectory)
    if (!folder) {
      return null
    }
    const cookiesPath = join(folder, 'cookies.sqlite')
    try {
      if (!(await stat(cookiesPath)).isFile()) {
        return null
      }
    } catch {
      return null
    }
    return { ...browser, cookiesPath, selectedProfile: profileDirectory }
  }

  const browserDef = CHROMIUM_BROWSERS.find((b) => b.family === browser.family)
  if (!browserDef) {
    return null
  }
  const root = browserRootPath(browserDef)
  if (!root) {
    return null
  }
  const profileDir = join(root, profileDirectory)
  const cookiesPath = await resolveChromiumCookiesPathAsync(profileDir)
  if (!cookiesPath) {
    return null
  }
  return {
    ...browser,
    cookiesPath,
    selectedProfile: profileDirectory
  }
}
