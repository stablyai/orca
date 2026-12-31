import type { BrowserImportPreview } from '#shared/browser/import/browser-data-import-types'
import {
  isTeamBrowserExtensionsBlocked,
  isTeamBrowserPasswordImportBlocked,
  isTeamBrowserCookieImportBlocked
} from '../browser-team-policy'
import {
  countProfilePasswordsInWorker,
  listCookieImportSourceSitesInWorker
} from '../cookies/sources/source-sites/browser-cookie-source-sites-client'
import { isSafeBrowserProfileDirectory } from '../cookies/sources/browser-cookie-source-profiles'
import { detectInstalledBrowserByFamily } from '../cookies/sources/installed-browser-detection'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import {
  classifyChromiumProfileExtensions,
  findSourceProfileDirectory,
  readExtensionSettingsMap
} from './browser-extensions-discovery'
import { readBrowserHistory } from './browser-history-import'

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
  const selected = { ...browser, selectedProfile: directory }
  const path = await findSourceProfileDirectory(selected)
  const [history, extensions, passwordCount, sites] = await Promise.all([
    available.history
      ? readBrowserHistory(selected, { rendererId, purpose: 'preview' }).catch(() => null)
      : null,
    available.extensions ? extensionChoices(path).catch(() => undefined) : undefined,
    available.passwords && path && !isTeamBrowserPasswordImportBlocked()
      ? countProfilePasswordsInWorker(path).catch(() => undefined)
      : undefined,
    available.cookies && !isTeamBrowserCookieImportBlocked()
      ? listCookieImportSourceSitesInWorker({
          browserFamily: family,
          browserProfile: directory
        }).catch(() => undefined)
      : undefined
  ])
  return {
    historyCount: history?.ok ? history.entries.length : undefined,
    extensions,
    passwordCount,
    siteCount: sites?.ok ? sites.sites.length : undefined
  }
}
