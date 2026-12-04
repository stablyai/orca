import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_PASSWORD_LOGIN_HANDLERS } from './browser-password-login'

function run(command: 'browser login' | 'browser logins', flags: Record<string, string | boolean>) {
  const call = vi.fn(async (method: string) => ({
    result:
      method === 'browser.passwordLogins'
        ? {
            origin: 'https://login.example.test',
            entries: [
              { id: 'e1', origin: 'https://login.example.test', username: 'ada', lastUsedAt: null },
              {
                id: 'e2',
                origin: 'https://login.example.test',
                username: '',
                lastUsedAt: Date.UTC(2026, 10, 30, 9, 15)
              }
            ]
          }
        : { status: 'filled', entryId: 'e1' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  const context = {
    flags: new Map(Object.entries({ page: 'page-1', ...flags })),
    cwd: '/tmp',
    client: { call, isRemote: false },
    json: false
  } as unknown as HandlerContext
  return { done: BROWSER_PASSWORD_LOGIN_HANDLERS[command]!(context), call }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it.each(['entry', 'username'])(
  'refuses an empty --%s instead of letting Orca pick',
  async (flag) => {
    const login = run('browser login', { [flag]: '' })
    await expect(login.done).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(login.call).not.toHaveBeenCalled()
  }
)

it('lists each saved login with its last use', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await run('browser logins', {}).done
  expect(log.mock.calls[0]?.[0]).toBe(
    [
      'Saved logins for https://login.example.test:',
      'e1  ada  https://login.example.test  never used',
      'e2  (no username)  https://login.example.test  last used 2026-11-30T09:15:00.000Z'
    ].join('\n')
  )
})
