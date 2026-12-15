import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_ENV_HANDLERS } from './browser-env'

describe('dialog accept', () => {
  it.each([
    [[['text', '']], ''],
    [[], undefined]
  ] as const)('sends prompt text %j as %j', async (textFlag, expected) => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const call = vi.fn(async () => ({ ok: true, result: { accepted: true } }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only cwd, json, flags and client.call.
    const context = {
      cwd: '/tmp',
      json: true,
      flags: new Map<string, string | boolean>([['page', 'page-1'], ...textFlag]),
      client: { call }
    } as unknown as HandlerContext

    await BROWSER_ENV_HANDLERS['dialog accept']!(context)

    logSpy.mockRestore()
    expect(call).toHaveBeenCalledWith(
      'browser.dialogAccept',
      expect.objectContaining({ page: 'page-1', text: expected })
    )
  })
})
