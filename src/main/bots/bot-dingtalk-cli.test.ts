import { runProcess } from '@orca/process-host'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { listDingTalkCalendars, readDingTalkCliStatus } from './bot-dingtalk-cli'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const output = (value: unknown) => ({
  code: 0,
  signal: null,
  stdout: JSON.stringify(value),
  stderr: '',
  timedOut: false
})

it('distinguishes an available login from a signed-out, missing or broken CLI', async () => {
  vi.mocked(runProcess)
    .mockResolvedValueOnce(output({ success: true, authenticated: true, token_valid: true }))
    .mockResolvedValueOnce(output({ success: true, authenticated: false }))
    .mockRejectedValueOnce(Object.assign(new Error('Executable missing'), { code: 'ENOENT' }))
    .mockResolvedValueOnce(
      output({ success: true, authenticated: false, reason: 'local_state_requires_repair' })
    )
    .mockResolvedValueOnce(
      output({ success: true, authenticated: true, token_valid: false, refresh_token_valid: true })
    )
    .mockResolvedValueOnce(
      output({ success: true, authenticated: true, refresh_token_valid: true })
    )

  await expect(readDingTalkCliStatus()).resolves.toBe('ready')
  await expect(readDingTalkCliStatus()).resolves.toBe('signed-out')
  await expect(readDingTalkCliStatus()).resolves.toBe('missing')
  await expect(readDingTalkCliStatus()).resolves.toBe('failed')
  // A valid refresh token can still act; an authenticated answer without token_valid is not one we understand.
  await expect(readDingTalkCliStatus()).resolves.toBe('ready')
  await expect(readDingTalkCliStatus()).resolves.toBe('failed')
})

const realPlatform = process.platform
const realPath = process.env.PATH
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  process.env.PATH = realPath
  vi.mocked(runProcess).mockReset()
})

it('starts the dws.cmd shim npm installs on Windows instead of the bare name', async () => {
  const bin = await mkdtemp(join(tmpdir(), 'dws-shim-'))
  await (await import('node:fs/promises')).writeFile(join(bin, 'dws.cmd'), '@echo off')
  Object.defineProperty(process, 'platform', { value: 'win32' })
  process.env.PATH = bin
  vi.mocked(runProcess).mockResolvedValueOnce(output({ success: true, authenticated: false }))

  await expect(readDingTalkCliStatus()).resolves.toBe('signed-out')
  expect(vi.mocked(runProcess).mock.calls[0]?.[0].program).toBe(join(bin, 'dws.cmd'))
  await rm(bin, { recursive: true, force: true })
})

it('returns only calendar fields and withholds CLI diagnostics on error', async () => {
  vi.mocked(runProcess)
    .mockResolvedValueOnce(
      output({
        success: true,
        result: [{ calendarId: 'primary', summary: 'Calendar', type: 'personal', token: 'secret' }]
      })
    )
    .mockResolvedValueOnce({ ...output({ success: false, token: 'secret' }), stderr: 'secret' })

  await expect(listDingTalkCalendars()).resolves.toEqual([
    { calendarId: 'primary', summary: 'Calendar', type: 'personal' }
  ])
  await expect(listDingTalkCalendars()).rejects.toThrow(
    'DingTalk calendar lookup failed. Check the DingTalk CLI in Connectors.'
  )
})
