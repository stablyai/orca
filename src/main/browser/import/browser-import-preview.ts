import type { BrowserImportPreview } from '#shared/browser/import/browser-data-import-types'
import {
  isTeamBrowserExtensionsBlocked,
  isTeamBrowserPasswordImportBlocked,
  isTeamBrowserCookieImportBlocked
} from '../browser-team-policy'
import {
  countProfilePasswordsInWorker,
  countCookieImportSourceSitesInWorker
} from '../cookies/sources/source-sites/browser-cookie-source-sites-client'
import { selectBrowserProfile } from '../cookies/sources/browser-cookie-detection'
import { isSafeBrowserProfileDirectory } from '../cookies/sources/browser-cookie-source-profiles'
import { detectInstalledBrowserByFamily } from '../cookies/sources/installed-browser-detection'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import {
  classifyChromiumProfileExtensions,
  findSourceProfileDirectory,
  readExtensionSettingsMap
} from './browser-extensions-discovery'
import { countBrowserHistory } from './browser-history-import'

async function extensionChoices(path: string | null) {
  if (!path || !isBrowserExtensionSupportEnabled() || isTeamBrowserExtensionsBlocked()) {
    return []
  }
  const settings = await readExtensionSettingsMap(path)
  if (!settings) {
    return undefined
  }
  const items = await classifyChromiumProfileExtensions(settings, path)
  return items.filter((item) => item.kind === 'installable').map(({ id, name }) => ({ id, name }))
}

export async function previewImportBrowser(
  family: string,
  directory: string,
  rendererId: number
): Promise<BrowserImportPreview> {
  if (!isSafeBrowserProfileDirectory(directory)) {
    return {}
  }
  const browser = await detectInstalledBrowserByFamily(family, {
    requireCookies: false,
    profileDirectory: directory
  })
  const available = browser?.profiles.find((profile) => profile.directory === directory)?.available
  if (!browser || browser.privacyDenied || !available) {
    return {}
  }
  const selected =
    browser.selectedProfile === directory
      ? browser
      : await selectBrowserProfile(browser, directory, { requireCookies: false })
  if (!selected) {
    return {}
  }
  const path = await findSourceProfileDirectory(selected)
  const [historyCount, extensions, passwordCount, siteCount] = await Promise.all([
    available.history
      ? countBrowserHistory(selected, rendererId).catch(() => undefined)
      : undefined,
    available.extensions ? extensionChoices(path).catch(() => undefined) : undefined,
    available.passwords && path && !isTeamBrowserPasswordImportBlocked()
      ? countProfilePasswordsInWorker(path).catch(() => undefined)
      : undefined,
    available.cookies && !isTeamBrowserCookieImportBlocked()
      ? countCookieImportSourceSitesInWorker(selected).catch(() => undefined)
      : undefined
  ])
  return { historyCount, extensions, passwordCount, siteCount }
}
