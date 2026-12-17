import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { terminalSendHandler } from './terminal-send'

it('refuses an explicitly empty --text instead of pressing Enter alone', async () => {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call')
  await expect(
    terminalSendHandler({
      client,
      cwd: process.cwd(),
      flags: new Map<string, string | boolean>([
        ['terminal', 'term_1'],
        ['text', ''],
        ['enter', true]
      ]),
      json: true
    })
  ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --text' })
  expect(call).not.toHaveBeenCalled()
})

it('refuses a blank --wait-submit instead of sending without the delivery wait', async () => {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'call',
    ok: true,
    result: { send: { handle: 'term_1', accepted: true, bytesWritten: 1 } },
    _meta: { runtimeId: 'host' }
  })
  await expect(
    terminalSendHandler({
      client,
      cwd: process.cwd(),
      flags: new Map<string, string | boolean>([
        ['terminal', 'term_1'],
        ['text', 'hi'],
        ['enter', true],
        ['wait-submit', '']
      ]),
      json: true
    })
  ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --wait-submit' })
  expect(call).not.toHaveBeenCalled()
})

it('still sends a bare Enter when --text is omitted', async () => {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'call',
    ok: true,
    result: { send: { handle: 'term_1', accepted: true, bytesWritten: 1 } },
    _meta: { runtimeId: 'host' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await terminalSendHandler({
      client,
      cwd: process.cwd(),
      flags: new Map<string, string | boolean>([
        ['terminal', 'term_1'],
        ['enter', true]
      ]),
      json: true
    })
    expect(call.mock.calls.map(([method]) => method)).toEqual(['terminal.send'])
    expect(call.mock.calls[0][1]).toMatchObject({ terminal: 'term_1', enter: true })
    expect(call.mock.calls[0][1]).not.toHaveProperty('agentPrompt')
  } finally {
    vi.restoreAllMocks()
  }
})
