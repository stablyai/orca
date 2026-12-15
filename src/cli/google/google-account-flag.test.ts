import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { googleCallParams } from './google-call'
import { GOOGLE_DEFAULT_HANDLERS } from './google-default-account'
import { GOOGLE_HANDLERS } from './google'

function emptyAccountContext(call: ReturnType<typeof vi.fn>): HandlerContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  return {
    flags: new Map<string, string | boolean>([['account', '']]),
    client: { call },
    json: true,
    cwd: process.cwd()
  } as unknown as HandlerContext
}

describe('orca google --account', () => {
  it('sends the named account and omits an absent one', () => {
    expect(
      googleCallParams(new Map<string, string | boolean>([['account', 'a@x.com']]))
    ).toMatchObject({
      account: 'a@x.com'
    })
    expect(googleCallParams(new Map<string, string | boolean>())).not.toHaveProperty('account')
  })

  it('refuses an explicitly empty --account instead of acting as the default account', () => {
    expect(() => googleCallParams(new Map<string, string | boolean>([['account', '']]))).toThrow(
      'Missing value for --account'
    )
  })

  it('refuses an empty --account instead of reading the default', async () => {
    const call = vi.fn()
    await expect(
      GOOGLE_DEFAULT_HANDLERS['google default']!(emptyAccountContext(call))
    ).rejects.toThrow('Missing value for --account')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses an empty --account instead of disconnecting the default account', async () => {
    const call = vi.fn()
    await expect(GOOGLE_HANDLERS['google disconnect']!(emptyAccountContext(call))).rejects.toThrow(
      'Missing value for --account'
    )
    expect(call).not.toHaveBeenCalled()
  })
})
