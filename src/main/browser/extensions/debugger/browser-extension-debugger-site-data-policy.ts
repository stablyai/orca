import { isPlainRecord } from '#shared/validation/plain-record'
import { hasBrowserExtensionHostPermission } from '../permissions/browser-extension-permission-grants'
import {
  isDebuggableUrl,
  type DebuggerCommandAccess,
  type DebuggerCommandScreen
} from './browser-extension-debugger-policy'

const STORAGE_ORIGIN_KEYS = ['origin', 'securityOrigin', 'ownerOrigin', 'issuerOrigin'] as const
const STORAGE_ORIGIN_METHODS = new Set([
  'Storage.clearDataForOrigin',
  'Storage.getUsageAndQuota',
  'Storage.overrideQuotaForOrigin',
  'Storage.trackCacheStorageForOrigin',
  'Storage.untrackCacheStorageForOrigin',
  'Storage.trackIndexedDBForOrigin',
  'Storage.untrackIndexedDBForOrigin'
])
const STORAGE_OWNER_ORIGIN_METHODS = new Set([
  'Storage.getInterestGroupDetails',
  'Storage.getSharedStorageMetadata',
  'Storage.getSharedStorageEntries',
  'Storage.setSharedStorageEntry',
  'Storage.deleteSharedStorageEntry',
  'Storage.clearSharedStorageEntries',
  'Storage.resetSharedStorageBudget'
])
const STORAGE_KEY_METHODS = new Set([
  'Storage.clearDataForStorageKey',
  'Storage.trackCacheStorageForStorageKey',
  'Storage.untrackCacheStorageForStorageKey',
  'Storage.trackIndexedDBForStorageKey',
  'Storage.untrackIndexedDBForStorageKey',
  'Storage.setStorageBucketTracking'
])
const STORAGE_FRAME_METHODS = new Set(['Storage.getStorageKeyForFrame', 'Storage.getStorageKey'])
const CACHE_ID_METHODS = new Set([
  'CacheStorage.deleteCache',
  'CacheStorage.deleteEntry',
  'CacheStorage.requestCachedResponse',
  'CacheStorage.requestEntries'
])
// Storage types guaranteed not to clear cookies; `'cookies'`, `'all'`, `'other'` or unknown tokens require cookie grants.
const NON_COOKIE_STORAGE_TYPES = new Set([
  'appcache',
  'file_systems',
  'indexeddb',
  'local_storage',
  'shader_cache',
  'websql',
  'service_workers',
  'cache_storage',
  'interest_groups',
  'shared_storage',
  'storage_buckets'
])

export function isAuthorizedDebuggerSiteUrl(
  access: DebuggerCommandAccess,
  candidateUrl: string
): boolean {
  const parsed = URL.parse(candidateUrl)
  if (!parsed || !isDebuggableUrl(access.extensionId, parsed.href)) {
    return false
  }
  const target = access.targetUrl ? URL.parse(access.targetUrl) : null
  if (
    target &&
    (target.protocol === 'http:' ||
      target.protocol === 'https:' ||
      target.protocol === 'chrome-extension:') &&
    parsed.origin === target.origin
  ) {
    return true
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    hasBrowserExtensionHostPermission([...(access.hostPatterns ?? [])], parsed.href)
  )
}

/** Matches Orca's Cookies API: requires both the `cookies` permission and a matching host grant. */
export function isAuthorizedDebuggerCookieUrl(
  access: DebuggerCommandAccess,
  candidateUrl: string
): boolean {
  if (!access.hasCookiesPermission) {
    return false
  }
  const parsed = URL.parse(candidateUrl)
  return Boolean(
    parsed &&
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    isDebuggableUrl(access.extensionId, parsed.href) &&
    hasBrowserExtensionHostPermission([...(access.hostPatterns ?? [])], parsed.href)
  )
}

function cookieTargetUrl(domain: string, rawPath: string, secure: boolean): string {
  const host = domain.replace(/^\./, '').trim()
  if (!host || /[/\s@:?#]/.test(host)) {
    return ''
  }
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  return `${secure ? 'https' : 'http'}://${host}${path}`
}

function isAuthorizedCookieMutationEntry(access: DebuggerCommandAccess, entry: unknown): boolean {
  if (!isPlainRecord(entry) || (entry.url === undefined && entry.domain === undefined)) {
    return false
  }
  if (
    entry.url !== undefined &&
    (typeof entry.url !== 'string' || !isAuthorizedDebuggerCookieUrl(access, entry.url))
  ) {
    return false
  }
  if (entry.domain !== undefined) {
    if (typeof entry.domain !== 'string') {
      return false
    }
    const path = typeof entry.path === 'string' && entry.path.startsWith('/') ? entry.path : '/'
    const httpsUrl = cookieTargetUrl(entry.domain, path, true)
    const httpUrl = cookieTargetUrl(entry.domain, path, false)
    if (!httpsUrl || !URL.parse(httpsUrl) || !isDebuggableUrl(access.extensionId, httpsUrl)) {
      return false
    }
    const allowed =
      entry.secure === true
        ? isAuthorizedDebuggerCookieUrl(access, httpsUrl)
        : isAuthorizedDebuggerCookieUrl(access, httpUrl) ||
          isAuthorizedDebuggerCookieUrl(access, httpsUrl)
    if (!allowed) {
      return false
    }
  }
  return true
}

export function filterAuthorizedDebuggerCookies(
  access: DebuggerCommandAccess,
  _requestedUrls: readonly string[],
  response: unknown
): unknown {
  if (!isPlainRecord(response) || !Array.isArray(response.cookies)) {
    return response
  }
  const cookies = response.cookies.filter((cookie) => {
    if (!isPlainRecord(cookie) || typeof cookie.domain !== 'string') {
      return false
    }
    const path = typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/'
    const url = cookieTargetUrl(cookie.domain, path, cookie.secure === true)
    return Boolean(url && isAuthorizedDebuggerCookieUrl(access, url))
  })
  return { ...response, cookies }
}

function isAuthorizedStorageKey(access: DebuggerCommandAccess, rawKey: unknown): boolean {
  const originPart = typeof rawKey === 'string' ? (rawKey.split('^')[0] ?? '') : ''
  return isAuthorizedDebuggerSiteUrl(access, originPart)
}

function isAuthorizedBucket(access: DebuggerCommandAccess, rawBucket: unknown): boolean {
  return isPlainRecord(rawBucket) && isAuthorizedStorageKey(access, rawBucket.storageKey)
}

export function screenStorageParameters(
  access: DebuggerCommandAccess,
  method: string,
  params: Record<string, unknown>
): string | null {
  for (const key of STORAGE_ORIGIN_KEYS) {
    if (
      key in params &&
      params[key] !== undefined &&
      (typeof params[key] !== 'string' || !isAuthorizedDebuggerSiteUrl(access, params[key]))
    ) {
      return `No host permissions for storage at '${key}'`
    }
  }
  if (
    'storageKey' in params &&
    params.storageKey !== undefined &&
    !isAuthorizedStorageKey(access, params.storageKey)
  ) {
    return "No host permissions for storage at 'storageKey'"
  }
  for (const bucketKey of ['storageBucket', 'bucket'] as const) {
    if (
      bucketKey in params &&
      params[bucketKey] !== undefined &&
      !isAuthorizedBucket(access, params[bucketKey])
    ) {
      return `No host permissions for storage at '${bucketKey}'`
    }
  }
  if (
    STORAGE_ORIGIN_METHODS.has(method) &&
    (typeof params.origin !== 'string' || !isAuthorizedDebuggerSiteUrl(access, params.origin))
  ) {
    return "No host permissions for storage at 'origin'"
  }
  if (
    STORAGE_OWNER_ORIGIN_METHODS.has(method) &&
    (typeof params.ownerOrigin !== 'string' ||
      !isAuthorizedDebuggerSiteUrl(access, params.ownerOrigin))
  ) {
    return "No host permissions for storage at 'ownerOrigin'"
  }
  if (STORAGE_KEY_METHODS.has(method) && !isAuthorizedStorageKey(access, params.storageKey)) {
    return "No host permissions for storage at 'storageKey'"
  }
  if (method === 'Storage.clearDataForOrigin' || method === 'Storage.clearDataForStorageKey') {
    const types =
      typeof params.storageTypes === 'string'
        ? params.storageTypes
            .split(',')
            .map((token) => token.trim().toLowerCase())
            .filter(Boolean)
        : []
    if (types.length === 0) {
      return "Invalid 'storageTypes' parameter"
    }
    if (!types.every((token) => NON_COOKIE_STORAGE_TYPES.has(token))) {
      if (!access.hasCookiesPermission) {
        return "The 'cookies' permission is required to clear cookie storage"
      }
      const targetSite =
        method === 'Storage.clearDataForOrigin'
          ? typeof params.origin === 'string'
            ? params.origin
            : ''
          : typeof params.storageKey === 'string'
            ? (params.storageKey.split('^')[0] ?? '')
            : ''
      if (!isAuthorizedDebuggerCookieUrl(access, targetSite)) {
        return 'No host permissions for cookies at the requested storage destination'
      }
    }
  }
  if (method === 'Storage.deleteStorageBucket' && !isAuthorizedBucket(access, params.bucket)) {
    return "No host permissions for storage at 'bucket'"
  }
  if (method === 'CacheStorage.requestCacheNames') {
    const hasScope =
      params.securityOrigin !== undefined ||
      params.storageKey !== undefined ||
      params.storageBucket !== undefined
    return hasScope ? null : "No host permissions for storage at 'CacheStorage.requestCacheNames'"
  }
  if (CACHE_ID_METHODS.has(method)) {
    const keyPart = typeof params.cacheId === 'string' ? (params.cacheId.split('|')[0] ?? '') : ''
    return isAuthorizedStorageKey(access, keyPart)
      ? null
      : "No host permissions for storage at 'cacheId'"
  }
  if (
    !STORAGE_ORIGIN_METHODS.has(method) &&
    !STORAGE_OWNER_ORIGIN_METHODS.has(method) &&
    !STORAGE_KEY_METHODS.has(method) &&
    !STORAGE_FRAME_METHODS.has(method) &&
    method !== 'Storage.deleteStorageBucket'
  ) {
    return `'${method}' is not allowed`
  }
  return null
}

export function screenCookieCommand(
  context: DebuggerCommandAccess,
  method: string,
  params: Record<string, unknown>
): DebuggerCommandScreen {
  if (!context.hasCookiesPermission) {
    return { refusal: "The 'cookies' permission is required for cookie commands" }
  }
  if (method === 'Network.getCookies') {
    if ('urls' in params && params.urls !== undefined) {
      return Array.isArray(params.urls) &&
        params.urls.every(
          (url) => typeof url === 'string' && isAuthorizedDebuggerCookieUrl(context, url)
        )
        ? { refusal: null, params }
        : { refusal: 'No host permissions for cookies at the requested URL' }
    }
    const targetUrl = context.targetUrl ?? ''
    return isAuthorizedDebuggerCookieUrl(context, targetUrl)
      ? { refusal: null, params: { ...params, urls: [targetUrl] } }
      : { refusal: 'No host permissions for cookies at the requested URL' }
  }
  if (method === 'Network.setCookie' || method === 'Network.deleteCookies') {
    return isAuthorizedCookieMutationEntry(context, params)
      ? { refusal: null, params }
      : { refusal: 'No host permissions for cookies at the requested destination' }
  }
  return Array.isArray(params.cookies) &&
    params.cookies.length > 0 &&
    params.cookies.every((entry) => isAuthorizedCookieMutationEntry(context, entry))
    ? { refusal: null, params }
    : { refusal: 'No host permissions for cookies at the requested destination' }
}
