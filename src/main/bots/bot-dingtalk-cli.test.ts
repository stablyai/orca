import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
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

  await expect(readDingTalkCliStatus()).resolves.toBe('ready')
  await expect(readDingTalkCliStatus()).resolves.toBe('signed-out')
  await expect(readDingTalkCliStatus()).resolves.toBe('missing')
  await expect(readDingTalkCliStatus()).resolves.toBe('failed')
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
