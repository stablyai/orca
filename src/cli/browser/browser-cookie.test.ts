import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserCookieSetResult } from '../../shared/browser/runtime/runtime-browser-contracts'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_COOKIE_HANDLERS } from './browser-cookie'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({}))
}))

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

function runCookieHandler(command: string, flags: [string, string][], result: unknown) {
  const call = vi.fn(async () => ({ result }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = BROWSER_COOKIE_HANDLERS[command]({
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  return { run, call }
}

function setCookieWithExpiry(expires: string) {
  return runCookieHandler(
    'cookie set',
    [
      ['name', 'session'],
      ['value', 'abc'],
      ['expires', expires]
    ],
    { set: true } satisfies BrowserCookieSetResult
  )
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

it('exits non-zero from cookie delete when no cookie matched', async () => {
  const { run } = runCookieHandler('cookie delete', [['name', 'session']], { deleted: false })
  await run
  expect(process.exitCode).toBe(1)
})
