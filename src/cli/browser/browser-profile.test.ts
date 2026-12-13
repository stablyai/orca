import { expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_PROFILE_HANDLERS } from './browser-profile'

it('rejects an empty --scope instead of defaulting to isolated', async () => {
  const call = vi.fn()
  const run = BROWSER_PROFILE_HANDLERS['tab profile create']({
    flags: new Map([
      ['label', 'Staging'],
      ['scope', '']
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: false
  })
  await expect(run).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Missing value for --scope'
  })
  expect(call).not.toHaveBeenCalled()
})
