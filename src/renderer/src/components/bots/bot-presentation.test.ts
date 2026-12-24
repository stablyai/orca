import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcFailure } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { botCreateErrorMessage, botErrorMessage } from './bot-presentation'

// The host's reply when a bot's Hermes is older than chats support (#46746).
const TOO_OLD_REPLY: RuntimeRpcFailure = {
  id: 'desktop-ipc',
  ok: false,
  error: {
    code: 'runtime_error',
    message: 'Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.',
    data: {
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: {
          reason: 'hostUnsupported',
          agentInstallation: {
            agent: 'hermes',
            installedVersion: '0.20.5',
            minimumVersion: '0.23.0'
          }
        }
      }
    }
  },
  _meta: { runtimeId: 'runtime-1' }
}

describe('botErrorMessage', () => {
  it('says why items are read-only, from a host that sends the code alone or with its failure', () => {
    const words =
      'This Orca is older than the one that last changed your items. Update Orca to edit them.'
    const reply = (data?: unknown): RuntimeRpcFailure => ({
      id: 'desktop-ipc',
      ok: false,
      error: {
        code: 'items_read_only',
        message: 'Items were updated by a newer Orca; update Orca to change them.',
        ...(data ? { data } : {})
      },
      _meta: { runtimeId: 'runtime-1' }
    })
    expect(botErrorMessage(new RuntimeRpcCallError(reply()))).toBe(words)
    expect(
      botErrorMessage(new RuntimeRpcCallError(reply({ botFailure: { code: 'itemsReadOnly' } })))
    ).toBe(words)
  })

  it('names the agent release a refused bot chat needs', () => {
    const message = botErrorMessage(new RuntimeRpcCallError(TOO_OLD_REPLY))

    expect(message).toContain('Hermes')
    expect(message).toContain('0.20.5')
    expect(message).toContain('0.23.0')
  })

  it('does not call a paired server this computer', () => {
    // The host's own words call itself this computer; a bot on a paired server is not this one.
    const error = new RuntimeRpcCallError(TOO_OLD_REPLY, {
      kind: 'environment',
      environmentId: 'env-1'
    })

    expect(botErrorMessage(error)).not.toContain('this computer')
  })

  it('says why the host refused a Quick add with no words in it', () => {
    const error = new RuntimeRpcCallError({
      id: 'desktop-ipc',
      ok: false,
      error: { code: 'runtime_error', message: 'bot_memory_no_fact' },
      _meta: { runtimeId: 'runtime-1' }
    })

    expect(botErrorMessage(error)).toBe('Add some words first.')
  })
})

describe('botErrorMessage on invalid_argument', () => {
  const refusal = (message: string): RuntimeRpcCallError =>
    new RuntimeRpcCallError({
      id: 'desktop-ipc',
      ok: false,
      error: { code: 'invalid_argument', message },
      _meta: { runtimeId: 'runtime-1' }
    })
  const generic = 'Something went wrong. Try again.'

  it('shows a sentence the host worded for people', () => {
    expect(botErrorMessage(refusal("Run this from a bot's chat."))).toBe(
      "Run this from a bot's chat."
    )
  })

  it.each(['~/.orca/bots/my_bot', 'D:\\Old files\\bots\\my_bot v1.2'])(
    'shows a sentence naming %j',
    (path) => {
      const sentence = `This bot's folder was moved or deleted. Restore it to ${path} to make changes.`
      expect(botErrorMessage(refusal(sentence))).toBe(sentence)
    }
  )

  it.each([
    'bot_not_found',
    'Too big: expected string to have <=200 characters',
    'invalid_argument',
    '   ',
    'Refused: tidy_now_busy happened.'
  ])('keeps the generic copy for %j', (message) => {
    expect(botErrorMessage(refusal(message))).toBe(generic)
  })
})

describe('botCreateErrorMessage', () => {
  // An older host's schema refusal of a purpose over its 200 limit.
  const olderHost = new RuntimeRpcCallError({
    id: 'desktop-ipc',
    ok: false,
    error: {
      code: 'invalid_argument',
      message: 'Too big: expected string to have <=200 characters'
    },
    _meta: { runtimeId: 'runtime-1' }
  })

  it('names the older limit when the host refused a long purpose', () => {
    const message = botCreateErrorMessage(olderHost, 'x'.repeat(201), 'build-box')
    expect(message).toContain('up to 200 characters')
    // Names the computer to update, so a paired one isn't read as this Mac.
    expect(message).toContain('update Orca on build-box')
  })

  it('keeps the generic copy when the purpose was within the older limit', () => {
    expect(botCreateErrorMessage(olderHost, 'x'.repeat(200), 'build-box')).toBe(
      'Something went wrong. Try again.'
    )
  })
})
