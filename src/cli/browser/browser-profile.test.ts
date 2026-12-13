import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BROWSER_PROFILE_HANDLERS } from './browser-profile'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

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

function runProfileDelete(deleted: boolean, json = false) {
  const response = {
    id: 'call',
    ok: true,
    result: { deleted, profileId: 'default' },
    _meta: { runtimeId: 'host' }
  }
  const call = vi.fn(async () => response)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = BROWSER_PROFILE_HANDLERS['tab profile delete']({
    flags: new Map([['profile', 'default']]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json
  })
  const output = () => log.mock.calls.map((args) => String(args[0])).join('\n')
  return { run, output, response }
}

it('exits non-zero from tab profile delete when the host deleted no profile', async () => {
  const { run, output } = runProfileDelete(false)
  await run

  expect(process.exitCode).toBe(1)
  expect(output()).toBe('Profile default was not deleted')
})

it('keeps the tab profile delete --json envelope unchanged when the host deleted no profile', async () => {
  const { run, output, response } = runProfileDelete(false, true)
  await run

  expect(process.exitCode).toBe(1)
  expect(JSON.parse(output())).toEqual(response)
})

it('leaves the exit code alone when tab profile delete deleted the profile', async () => {
  const { run, output } = runProfileDelete(true)
  await run

  expect(process.exitCode).toBeUndefined()
  expect(output()).toBe('Deleted profile default')
})
