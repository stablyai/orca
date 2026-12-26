import { webContents } from 'electron'
import { CHROME_WEB_STORE_ORIGIN } from '../../../../shared/browser/extensions/browser-extension-webstore'
import { extensionHasPermission } from '../api-runtime/browser-extension-namespace-registry'
import { getBrowserExtensionDocumentId } from '../tabs-and-windows/browser-extension-document-ids'

// activeTab: invoking an extension on a tab grants temporary access to its current document until navigation/reload, crash, close, unload, or permission removal.
let nextGrantId = 1
type ActiveTabEntry = {
  grantId: number
  session: Electron.Session
  origin: string | null
  documentId: string | null
}
const grantsByTabId = new Map<number, Map<string, ActiveTabEntry>>()

const isStoreUrl = (u: URL | null): boolean =>
  u !== null &&
  (u.origin === CHROME_WEB_STORE_ORIGIN ||
    (/^https?:$/.test(u.protocol) &&
      (u.hostname === 'chromewebstore.google.com' || u.hostname === 'chrome.google.com')))
export const isRestrictedChromeWebStoreUrl = (raw: string): boolean => isStoreUrl(URL.parse(raw))
const scriptableOriginOf = (u: URL | null): string | null =>
  u && /^https?:$/.test(u.protocol) && u.origin !== 'null' && !isStoreUrl(u) ? u.origin : null
// Blob pages keep their embedded http(s) origin for request matching while staying non-scriptable.
const requestOriginOf = (u: URL | null): string | null =>
  u ? scriptableOriginOf(u.protocol === 'blob:' ? URL.parse(u.origin) : u) : null
export const getActiveTabScriptableOrigin = (raw: string): string | null =>
  scriptableOriginOf(URL.parse(raw))
const mainDocId = (c: Electron.WebContents): string | null =>
  c.mainFrame && !c.mainFrame.isDestroyed() ? getBrowserExtensionDocumentId(c.mainFrame) : null
const originOf = (u: URL | null): string | null => (u && u.origin !== 'null' ? u.origin : null)
function deleteGrant(tabId: number, extensionId: string): void {
  const grants = grantsByTabId.get(tabId)
  grants?.delete(extensionId)
  if (grants?.size === 0) {
    grantsByTabId.delete(tabId)
  }
}
function readLiveGrant(extensionId: string, tabId: number) {
  const grant = grantsByTabId.get(tabId)?.get(extensionId)
  if (!grant) {
    return null
  }
  const contents = webContents.fromId(tabId)
  const url = contents && !contents.isDestroyed() ? contents.getURL() : ''
  const parsed = URL.parse(url)
  if (
    !contents ||
    contents.isDestroyed() ||
    contents.session !== grant.session ||
    (grant.documentId !== null && mainDocId(contents) !== grant.documentId) ||
    originOf(parsed) !== grant.origin
  ) {
    deleteGrant(tabId, extensionId)
    return null
  }
  return { grant, contents, parsed }
}
export function grantBrowserExtensionActiveTab(extension: Electron.Extension, tabId: number): void {
  const contents = webContents.fromId(tabId)
  if (
    !contents ||
    contents.isDestroyed() ||
    !extensionHasPermission(extension, 'activeTab', contents.session)
  ) {
    return
  }
  const grants = grantsByTabId.get(tabId) ?? new Map<string, ActiveTabEntry>()
  grants.set(extension.id, {
    grantId: nextGrantId++,
    session: contents.session,
    origin: originOf(URL.parse(contents.getURL())),
    documentId: mainDocId(contents)
  })
  grantsByTabId.set(tabId, grants)
}
export function hasBrowserExtensionActiveTab(extensionId: string, tabId: number): boolean {
  return readLiveGrant(extensionId, tabId) !== null
}
export function getBrowserExtensionActiveTabScriptGrant(
  extension: Electron.Extension,
  session: Electron.Session,
  tabId: number
) {
  const live = extensionHasPermission(extension, 'activeTab', session)
    ? readLiveGrant(extension.id, tabId)
    : null
  const origin = live?.contents.session === session ? scriptableOriginOf(live.parsed) : null
  const g = live?.grant
  return live && g && origin && origin === g.origin && g.documentId !== null
    ? { grantId: g.grantId, tabId, contents: live.contents, origin, documentId: g.documentId }
    : null
}
export function browserExtensionActiveTabCovers(
  extensionId: string,
  tabId: number,
  url: string
): boolean {
  const live = readLiveGrant(extensionId, tabId)
  return Boolean(
    live?.grant.origin &&
    requestOriginOf(live.parsed) === live.grant.origin &&
    requestOriginOf(URL.parse(url)) === live.grant.origin
  )
}
export function revokeBrowserExtensionActiveTab(tabId: number): void {
  grantsByTabId.delete(tabId)
}
export function revokeBrowserExtensionActiveTabInSession(
  sess: Electron.Session,
  extensionId: string
): void {
  for (const [tabId, grants] of grantsByTabId) {
    if (grants.get(extensionId)?.session === sess) {
      deleteGrant(tabId, extensionId)
    }
  }
}
