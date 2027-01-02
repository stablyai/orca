import { describe, expect, it, vi } from 'vitest'
import { CHAT_HANDLERS, parseChatForkSplit } from './chat'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'

function makeClient(callImpl: RuntimeClient['call'], isRemote = false): RuntimeClient {
  return {
    isRemote,
    call: callImpl
  } as unknown as RuntimeClient
}

describe('parseChatForkSplit', () => {
  it('returns undefined when omitted', () => {
    expect(parseChatForkSplit(undefined)).toBeUndefined()
  })

  it('accepts right and down case-insensitively', () => {
    expect(parseChatForkSplit('right')).toBe('right')
    expect(parseChatForkSplit('DOWN')).toBe('down')
    expect(parseChatForkSplit('  right  ')).toBe('right')
  })

  it('rejects invalid split values', () => {
    expect(() => parseChatForkSplit('left')).toThrow(RuntimeClientError)
    expect(() => parseChatForkSplit('horizontal')).toThrow(RuntimeClientError)
  })
})

describe('chat fork handler', () => {
  it('forwards session, split, name, prompt, and focus to agentSession.fork', async () => {
    const call = vi.fn().mockResolvedValue({
      ok: true,
      result: { sessionId: 'sess_fork_123' }
    })
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await CHAT_HANDLERS['chat fork']({
        flags: {
          session: 'orca_session_id:sess_src_1',
          split: 'down',
          name: 'Alt exploration',
          prompt: 'Try approach B',
          focus: true
        },
        client: makeClient(call),
        json: false
      } as Parameters<(typeof CHAT_HANDLERS)['chat fork']>[0])

      expect(call).toHaveBeenCalledWith('agentSession.fork', {
        sessionId: 'sess_src_1',
        split: 'down',
        name: 'Alt exploration',
        prompt: 'Try approach B',
        focus: true
      })
    } finally {
      stdoutSpy.mockRestore()
    }
  })

  it('explains missing chat refusal clearly', async () => {
    const call = vi
      .fn()
      .mockRejectedValue(
        new RuntimeClientError('agent_session_identity_required', 'agent_session_identity_required')
      )

    await expect(
      CHAT_HANDLERS['chat fork']({
        flags: { session: 'sess_missing' },
        client: makeClient(call),
        json: false
      } as Parameters<(typeof CHAT_HANDLERS)['chat fork']>[0])
    ).rejects.toThrow('No chat with session id sess_missing on this host.')
  })

  it('requires --session on a remote host', async () => {
    const call = vi.fn()

    await expect(
      CHAT_HANDLERS['chat fork']({
        flags: {},
        client: makeClient(call, true),
        json: false
      } as Parameters<(typeof CHAT_HANDLERS)['chat fork']>[0])
    ).rejects.toThrow('Missing required --session: on a paired host')
    expect(call).not.toHaveBeenCalled()
  })
})
