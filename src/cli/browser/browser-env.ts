import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler } from '../dispatch/dispatch'
import { printBrowserResult } from './browser-result-output'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getRequiredFiniteNumber,
  getRequiredPositiveNumber,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'

export const BROWSER_ENV_HANDLERS: Record<string, CommandHandler> = {
  viewport: async ({ flags, client, cwd, json }) => {
    if (flags.has('reset')) {
      if (['width', 'height', 'scale', 'mobile'].some((flag) => flags.has(flag))) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--reset takes no --width, --height, --scale or --mobile'
        )
      }
      const target = await getBrowserCommandTarget(flags, cwd, client)
      const result = await client
        .call('browser.viewport', { reset: true, ...target })
        .catch((error: unknown) => {
          // Hosts from before --reset still require a size.
          if (error instanceof Error && error.message.includes('Width and height must be')) {
            throw new RuntimeClientError(
              'invalid_argument',
              "This Orca can't reset the viewport; update it, or set a size instead."
            )
          }
          throw error
        })
      printBrowserResult(result, json, () => 'Viewport reset')
      return
    }
    const width = getRequiredPositiveNumber(flags, 'width')
    const height = getRequiredPositiveNumber(flags, 'height')
    // The host checks the size and scale ranges, so older CLIs get the same errors.
    const params: Record<string, unknown> = { width, height, hold: true }
    const scale = getOptionalStringFlag(flags, 'scale')
    if (scale) {
      const n = Number(scale)
      if (!Number.isFinite(n) || n <= 0) {
        throw new RuntimeClientError('invalid_argument', '--scale must be a positive number')
      }
      params.deviceScaleFactor = n
    }
    if (flags.has('mobile')) {
      params.mobile = true
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call<
      Exclude<RpcResultByMethod['browser.viewport'], { reset: true }>
    >('browser.viewport', params)
    printBrowserResult(
      result,
      json,
      (v) => `Viewport set to ${v.width}×${v.height}${v.mobile ? ' (mobile)' : ''}`
    )
  },
  geolocation: async ({ flags, client, cwd, json }) => {
    const latitude = getRequiredFiniteNumber(flags, 'latitude')
    const longitude = getRequiredFiniteNumber(flags, 'longitude')
    const params: Record<string, unknown> = { latitude, longitude }
    const accuracy = getOptionalStringFlag(flags, 'accuracy')
    if (accuracy) {
      const n = Number(accuracy)
      if (!Number.isFinite(n) || n <= 0) {
        throw new RuntimeClientError('invalid_argument', '--accuracy must be a positive number')
      }
      params.accuracy = n
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call<RpcResultByMethod['browser.geolocation']>(
      'browser.geolocation',
      params
    )
    printBrowserResult(result, json, (v) => `Geolocation set to ${v.latitude}, ${v.longitude}`)
  },
  'set device': async ({ flags, client, cwd, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.setDevice', { name, ...target })
    printBrowserResult(result, json, () => `Device emulation set to ${name}`)
  },
  'set offline': async ({ flags, client, cwd, json }) => {
    const state = getPresentStringFlag(flags, 'state')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.setOffline', { state, ...target })
    printBrowserResult(result, json, () => `Offline mode ${state ?? 'toggled'}`)
  },
  'set headers': async ({ flags, client, cwd, json }) => {
    const headers = getRequiredStringFlag(flags, 'headers')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.setHeaders', { headers, ...target })
    printBrowserResult(result, json, () => 'Extra HTTP headers set')
  },
  'set credentials': async ({ flags, client, cwd, json }) => {
    const user = getRequiredStringFlag(flags, 'user')
    // HTTP basic auth permits empty passwords.
    const pass = getRequiredStringFlagAllowingEmpty(flags, 'pass')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.setCredentials', {
      user,
      pass,
      ...target
    })
    printBrowserResult(result, json, () => `HTTP auth credentials set for ${user}`)
  },
  'set media': async ({ flags, client, cwd, json }) => {
    const colorScheme = getOptionalStringFlag(flags, 'color-scheme')
    const reducedMotion = getOptionalStringFlag(flags, 'reduced-motion')
    const forcedColors = getPresentStringFlag(flags, 'forced-colors')
    if (forcedColors !== undefined && !['active', 'none', 'reset'].includes(forcedColors)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--forced-colors takes active, none or reset'
      )
    }
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Older hosts ignore unknown media fields. A distinct method fails before changing the page.
    const result =
      forcedColors === undefined
        ? await client.call<unknown>('browser.setMedia', { colorScheme, reducedMotion, ...target })
        : await client.call<unknown>('browser.setPageEmulation', {
            ...target,
            override: { kind: 'media', colorScheme, reducedMotion, forcedColors }
          })
    printBrowserResult(result, json, () => 'Media preferences set')
  },
  'set timezone': async ({ flags, client, cwd, json }) => {
    const reset = flags.has('reset')
    if (reset === flags.has('timezone')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --timezone <IANA name> or --reset'
      )
    }
    const timezone = reset ? null : getRequiredStringFlag(flags, 'timezone')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.setPageEmulation', {
      ...target,
      override: { kind: 'timezone', timezone }
    })
    printBrowserResult(result, json, () => (reset ? 'Page time zone reset' : 'Page time zone set'))
  },
  'clipboard read': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.clipboardRead', target)
    printBrowserResult(result, json, (v) => JSON.stringify(v, null, 2))
  },
  'clipboard write': async ({ flags, client, cwd, json }) => {
    const text = getRequiredStringFlag(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.clipboardWrite', { text, ...target })
    printBrowserResult(result, json, () => 'Clipboard updated')
  },
  'dialog accept': async ({ flags, client, cwd, json }) => {
    const text = getOptionalStringFlagAllowingEmpty(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.dialogAccept', { text, ...target })
    printBrowserResult(result, json, () => 'Dialog accepted')
  },
  'dialog dismiss': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.dialogDismiss', target)
    printBrowserResult(result, json, () => 'Dialog dismissed')
  }
}
