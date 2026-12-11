import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_COOKIE_HANDLERS } from './browser-cookie'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({}))
}))

afterEach(() => {
  vi.restoreAllMocks()
})

function setCookieWithExpiry(expires: string) {
  const call = vi.fn(async () => ({ result: { success: true } }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = BROWSER_COOKIE_HANDLERS['cookie set']({
    flags: new Map([
      ['name', 'session'],
      ['value', 'abc'],
      ['expires', expires]
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  return { run, call }
}

// Number('  ') is 0, so a blank value would otherwise set an already-expired epoch cookie.
it.each(['   ', '\t', ' \n '])(
  'rejects whitespace-only --expires %j before sending',
  async (raw) => {
    const { run, call } = setCookieWithExpiry(raw)
    await expect(run).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()
  }
)

it('still sends an explicit --expires 0', async () => {
  const { run, call } = setCookieWithExpiry('0')
  await run
  expect(call).toHaveBeenCalledWith('browser.cookie.set', expect.objectContaining({ expires: 0 }))
})
