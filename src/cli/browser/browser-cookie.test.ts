import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { BROWSER_COOKIE_HANDLERS } from './browser-cookie'

vi.mock('./browser-command-target', () => ({
  getBrowserCommandTarget: vi.fn(async () => ({}))
}))

vi.mock('../output/command-result-output', () => ({
  printResult: vi.fn()
}))

function createClient() {
  return {
    call: vi.fn(async () => ({ success: true }))
  }
}

async function runCookieSet(expires: string, client = createClient()) {
  const handler = BROWSER_COOKIE_HANDLERS['cookie set']
  return handler({
    flags: new Map<string, string | boolean>([
      ['name', 'session'],
      ['value', 'abc'],
      ['expires', expires]
    ]),
    client,
    cwd: process.cwd(),
    json: false
  } as never)
}

describe('browser cookie set --expires validation', () => {
  let client: ReturnType<typeof createClient>

  beforeEach(() => {
    client = createClient()
  })

  it.each(['   ', '\t', ' \n ', '  \t  '])(
    'rejects whitespace-only --expires %j with invalid_argument and sends nothing',
    async (expires) => {
      let caught: unknown
      try {
        await runCookieSet(expires, client)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(RuntimeClientError)
      expect(caught).toMatchObject({ code: 'invalid_argument' })
      expect(client.call).not.toHaveBeenCalled()
    }
  )

  it('still sends a literal 0 expiry unchanged', async () => {
    await runCookieSet('0', client)
    expect(client.call).toHaveBeenCalledWith(
      'browser.cookie.set',
      expect.objectContaining({ name: 'session', value: 'abc', expires: 0 })
    )
  })

  it('still sends a valid timestamp expiry unchanged', async () => {
    await runCookieSet('1900000000', client)
    expect(client.call).toHaveBeenCalledWith(
      'browser.cookie.set',
      expect.objectContaining({ expires: 1900000000 })
    )
  })
})
