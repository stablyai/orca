import { expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { PLUGIN_DEV_REQUEST_HANDLERS } from './plugin-dev-request'

function request(data: string | boolean, call: (...args: unknown[]) => Promise<unknown>) {
  return PLUGIN_DEV_REQUEST_HANDLERS['plugin request']({
    flags: new Map([
      ['plugin', 'acme.notes'],
      ['name', 'notes.list'],
      ['data', data]
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler uses only client.call, supplied here.
    client: { call } as never,
    cwd: '/',
    json: true
  })
}

it('limits --data by the bytes the caller passed, before parsing', async () => {
  const call = vi.fn(async () => ({ result: { pluginKey: 'acme.notes', name: 'notes.list' } }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  // 65,537 raw bytes that parse to `[]`; one space fewer is exactly 64 KiB and goes through.
  const padded = `[${' '.repeat(65_535)}]`
  await expect(request(padded, call)).rejects.toThrow(RuntimeClientError)
  await expect(request(padded, call)).rejects.toThrow(/at most 64 KiB/)
  expect(call).not.toHaveBeenCalled()

  await expect(request(`[${' '.repeat(65_534)}]`, call)).resolves.toBeUndefined()
  expect(call).toHaveBeenCalledTimes(1)
})

it('rejects a bare or blank --data instead of sending null', async () => {
  const call = vi.fn(async () => ({ result: { pluginKey: 'acme.notes', name: 'notes.list' } }))
  for (const data of [true, '', '  ']) {
    await expect(request(data, call)).rejects.toThrow(/needs a JSON value/)
  }
  expect(call).not.toHaveBeenCalled()
})
