import type {
  BrowserClientPageRendererIdentity as RendererIdentity,
  BrowserClientPageRendererOutcome as RendererOutcome,
  BrowserClientPageRendererReply as RendererReply,
  BrowserClientPageRendererRequest as RendererRequest,
  BrowserClientPageRetiredGuest as RetiredGuest
} from '../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'

// Keep preload Zod-free; matches constants and schemas in browser-client-page-renderer-protocol.ts.
export const BROWSER_CLIENT_PAGE_RENDERER_REQUEST_CHANNEL =
  'browser:clientPageRendererRequest' as const
export const BROWSER_CLIENT_PAGE_RENDERER_REPLY_CHANNEL = 'browser:clientPageRendererReply' as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value
}

function isNonEmptyString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= max
}

function isNonNegativeInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function isPositiveInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
}

function parseIdentity(value: unknown): RendererIdentity | null {
  if (!isRecord(value)) {
    return null
  }
  const partition = own(value, 'partition')
  const browserPageId = own(value, 'browserPageId')
  const pageHostGeneration = own(value, 'pageHostGeneration')
  if (
    !isNonEmptyString(partition, 512) ||
    !isNonEmptyString(browserPageId, 256) ||
    !isPositiveInt(pageHostGeneration, 0xffff_ffff)
  ) {
    return null
  }
  return { partition, browserPageId, pageHostGeneration }
}

function parseRetiredGuest(value: unknown): RetiredGuest | null {
  if (!isRecord(value)) {
    return null
  }
  const status = own(value, 'status')
  if (status === 'absent' || status === 'unknown') {
    return { status }
  }
  if (status === 'retiring') {
    const webContentsId = own(value, 'webContentsId')
    if (!isPositiveInt(webContentsId)) {
      return null
    }
    return { status: 'retiring', webContentsId }
  }
  return null
}

export function parseRendererRequest(value: unknown): RendererRequest | null {
  if (!isRecord(value)) {
    return null
  }
  const type = own(value, 'type')
  const requestId = own(value, 'requestId')
  const page = parseIdentity(own(value, 'page'))
  if (!isNonEmptyString(requestId, 256) || !page) {
    return null
  }
  if (type === 'mountPage') {
    const rawRevision = own(value, 'metadataRevision')
    const restoresHistory = own(value, 'restoresHistory')
    if (
      (rawRevision !== undefined && !isNonNegativeInt(rawRevision)) ||
      (restoresHistory !== undefined && typeof restoresHistory !== 'boolean')
    ) {
      return null
    }
    return {
      type,
      requestId,
      page,
      ...(rawRevision === undefined ? {} : { metadataRevision: rawRevision }),
      ...(restoresHistory === undefined ? {} : { restoresHistory })
    }
  }
  if (type === 'retirePage') {
    return { type, requestId, page }
  }
  if (type === 'rekeyPage') {
    const nextPage = parseIdentity(own(value, 'nextPage'))
    return nextPage ? { type: 'rekeyPage', requestId, page, nextPage } : null
  }
  return null
}

export function parseRendererOutcome(value: unknown): RendererOutcome | null {
  if (!isRecord(value)) {
    return null
  }
  const type = own(value, 'type')
  if (type === 'mounted') {
    const webContentsId = own(value, 'webContentsId')
    return isPositiveInt(webContentsId) ? { type: 'mounted', webContentsId } : null
  }
  if (type === 'retired') {
    const rawGuest = own(value, 'guest')
    if (rawGuest === undefined) {
      return Object.hasOwn(value, 'guest')
        ? { type: 'retired', guest: undefined }
        : { type: 'retired' }
    }
    const guest = parseRetiredGuest(rawGuest)
    return guest ? { type: 'retired', guest } : null
  }
  if (type === 'rekeyed') {
    return { type: 'rekeyed' }
  }
  if (type === 'failed') {
    const errorCode = own(value, 'errorCode')
    return isNonEmptyString(errorCode, 256) ? { type: 'failed', errorCode } : null
  }
  return null
}

export function parseRendererReply(value: unknown): RendererReply | null {
  if (!isRecord(value)) {
    return null
  }
  const type = own(value, 'type')
  const requestId = own(value, 'requestId')
  const page = parseIdentity(own(value, 'page'))
  if (!isNonEmptyString(requestId, 256) || !page) {
    return null
  }
  if (type === 'mounted') {
    const webContentsId = own(value, 'webContentsId')
    return isPositiveInt(webContentsId) ? { type: 'mounted', requestId, page, webContentsId } : null
  }
  if (type === 'retired') {
    const rawGuest = own(value, 'guest')
    if (rawGuest === undefined) {
      return Object.hasOwn(value, 'guest')
        ? { type: 'retired', requestId, page, guest: undefined }
        : { type: 'retired', requestId, page }
    }
    const guest = parseRetiredGuest(rawGuest)
    return guest ? { type: 'retired', requestId, page, guest } : null
  }
  if (type === 'rekeyed') {
    const nextPage = parseIdentity(own(value, 'nextPage'))
    return nextPage ? { type: 'rekeyed', requestId, page, nextPage } : null
  }
  if (type === 'failed') {
    const operation = own(value, 'operation')
    const errorCode = own(value, 'errorCode')
    if (
      (operation !== 'mountPage' && operation !== 'retirePage' && operation !== 'rekeyPage') ||
      !isNonEmptyString(errorCode, 256)
    ) {
      return null
    }
    return { type: 'failed', requestId, page, operation, errorCode }
  }
  return null
}
