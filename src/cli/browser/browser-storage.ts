import type { CommandHandler } from '../dispatch/dispatch'
import { printBrowserResult } from './browser-result-output'
import { getRequiredStringFlag, getRequiredStringFlagAllowingEmpty } from '../arguments/flags'
import { getBrowserCommandTarget } from './browser-command-target'

export const BROWSER_STORAGE_HANDLERS: Record<string, CommandHandler> = {
  'storage local get': async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.local.get', { key, ...target })
    printBrowserResult(result, json, (v) => JSON.stringify(v, null, 2))
  },
  'storage local set': async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    // An empty value differs from an absent key.
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.local.set', {
      key,
      value,
      ...target
    })
    printBrowserResult(result, json, () => `localStorage["${key}"] set`)
  },
  'storage local clear': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.local.clear', target)
    printBrowserResult(result, json, () => 'localStorage cleared')
  },
  'storage session get': async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.session.get', { key, ...target })
    printBrowserResult(result, json, (v) => JSON.stringify(v, null, 2))
  },
  'storage session set': async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.session.set', {
      key,
      value,
      ...target
    })
    printBrowserResult(result, json, () => `sessionStorage["${key}"] set`)
  },
  'storage session clear': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.storage.session.clear', target)
    printBrowserResult(result, json, () => 'sessionStorage cleared')
  }
}
