import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler } from '../dispatch/dispatch'
import { printBrowserResult } from './browser-result-output'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'
import { BROWSER_COOKIE_IMPORT_HANDLERS } from './browser-cookie-import'

function getOptionalCookieExpiry(flags: Map<string, string | boolean>): number | undefined {
  if (!flags.has('expires')) {
    return undefined
  }
  const rawExpires = flags.get('expires')
  if (typeof rawExpires !== 'string' || rawExpires.trim().length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --expires.')
  }
  const expires = Number(rawExpires)
  if (!Number.isFinite(expires) || expires < 0) {
    throw new RuntimeClientError('invalid_argument', `Invalid --expires value: ${rawExpires}`)
  }
  return expires
}

function getOptionalCookieGetUrl(flags: Map<string, string | boolean>): string | undefined {
  // Preserve trailing non-ASCII whitespace (e.g. U+00A0) so URL.parse encodes the path instead of querying another path.
  const url = getPresentStringFlag(flags, 'url')
  if (url !== undefined && url.trim().length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --url')
  }
  return url
}

export const BROWSER_COOKIE_HANDLERS: Record<string, CommandHandler> = {
  ...BROWSER_COOKIE_IMPORT_HANDLERS,
  'cookie get': async ({ flags, client, cwd, json }) => {
    const url = getOptionalCookieGetUrl(flags)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.cookie.get', {
      url,
      ...target
    })
    printBrowserResult(result, json, (v) => {
      if (v.cookies.length === 0) {
        return 'No cookies'
      }
      return v.cookies.map((c) => `${c.name}=${c.value} (${c.domain})`).join('\n')
    })
  },
  'cookie set': async ({ flags, client, cwd, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    // An empty cookie value clears its content without removing the cookie.
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const params: Record<string, unknown> = { name, value }
    const domain = getPresentStringFlag(flags, 'domain')
    const path = getPresentNonBlankStringFlag(flags, 'path')
    const sameSite = getPresentNonBlankStringFlag(flags, 'sameSite')
    const expires = getOptionalCookieExpiry(flags)
    if (domain) {
      params.domain = domain
    }
    if (path) {
      params.path = path
    }
    if (flags.has('secure')) {
      params.secure = true
    }
    if (flags.has('httpOnly')) {
      params.httpOnly = true
    }
    if (sameSite) {
      params.sameSite = sameSite
    }
    if (expires !== undefined) {
      params.expires = expires
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call<RpcResultByMethod['browser.cookie.set']>(
      'browser.cookie.set',
      params
    )
    const set = result.result.set === true
    printBrowserResult(result, json, () =>
      set ? `Cookie "${name}" set` : `Failed to set cookie "${name}"`
    )
    // A reported failure should stop shell chains like `orca browser cookie set ... && next`.
    if (!set) {
      process.exitCode = 1
    }
  },
  'cookie delete': async ({ flags, client, cwd, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const params: Record<string, unknown> = { name }
    const domain = getPresentStringFlag(flags, 'domain')
    const url = getPresentStringFlag(flags, 'url')
    if (domain) {
      params.domain = domain
    }
    if (url) {
      params.url = url
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call<RpcResultByMethod['browser.cookie.delete']>(
      'browser.cookie.delete',
      params
    )
    const deleted = result.result.deleted !== false
    printBrowserResult(result, json, () =>
      deleted ? `Cookie "${name}" deleted` : `No cookie "${name}" found`
    )
    // No matching cookie means nothing was deleted, so `cookie delete && next` stops.
    if (!deleted) {
      process.exitCode = 1
    }
  }
}
