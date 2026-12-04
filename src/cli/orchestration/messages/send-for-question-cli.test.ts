import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_COMMAND_SPECS } from '../../specs/orchestration'

describe('orchestration send --for CLI wiring', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('documents --for in send help and forwards it as forQuestion, surfacing questionNotLinked', async () => {
    const sendSpec = ORCHESTRATION_COMMAND_SPECS.find(
      (entry) => entry.path.join(' ') === 'orchestration send'
    )
    expect(sendSpec?.allowedFlags).toContain('for')
    expect(sendSpec?.usage).toContain('[--for <message_id>]')
    expect(sendSpec?.notes?.some((note) => note.includes('--for <message id>'))).toBe(true)

    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const sentPayloads: unknown[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'orchestration.send') {
        sentPayloads.push(params)
        return {
          id: 'req_cli_for',
          ok: true,
          result: {
            message: { id: 'msg_sent_1' },
            forQuestion: {
              question: 'msg_closed_1',
              linked: false,
              why: 'msg_closed_1 is already closed'
            }
          },
          _meta: { runtimeId: 'rt_test' }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
      logged.push(String(line ?? ''))
    })

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_running_1'],
        ['subject', 'Steer via CLI'],
        ['body', 'Check this'],
        ['for', 'msg_closed_1']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    expect(sentPayloads).toEqual([
      expect.objectContaining({
        to: 'dispatch:ctx_running_1',
        forQuestion: 'msg_closed_1'
      })
    ])
    expect(logged.join('\n')).toContain(
      'questionNotLinked="msg_closed_1: msg_closed_1 is already closed"'
    )
  })
})
