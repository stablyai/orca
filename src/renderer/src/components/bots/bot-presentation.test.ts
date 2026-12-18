import { describe, expect, it } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcFailure } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { botCreateErrorMessage, botErrorMessage, botGroupSaveError } from './bot-presentation'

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

describe('botGroupSaveError', () => {
  it('formats member setup failures with operation heading, host-aware refusal, and picker next step', () => {
    const pairedTooOld = new RuntimeRpcCallError(
      {
        id: 'desktop-ipc',
        ok: false,
        error: {
          code: 'runtime_error',
          message:
            'Unable to set up Atlas. Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.',
          data: {
            botFailure: {
              code: 'groupBotSessionRefused',
              params: {
                name: 'Atlas',
                reason: 'Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.'
              }
            },
            botId: 'bot-atlas',
            refusal:
              TOO_OLD_REPLY.error.data && (TOO_OLD_REPLY.error.data as { refusal: unknown }).refusal
          }
        },
        _meta: { runtimeId: 'runtime-1' }
      },
      { kind: 'environment', environmentId: 'env-1' }
    )

    const createResult = botGroupSaveError(pairedTooOld, { editing: false, soleSelection: false })
    expect(createResult.kind).toBe('member')
    if (createResult.kind === 'member') {
      expect(createResult.heading).toBe("Couldn't create group")
      expect(createResult.body).toContain('Unable to set up Atlas.')
      expect(createResult.body).toContain('0.20.5')
      expect(createResult.body).toContain('0.23.0')
      expect(createResult.body).not.toContain('this computer')
      expect(createResult.body).toContain('Deselect Atlas to continue.')
    }

    const soleEdit = botGroupSaveError(
      new RuntimeRpcCallError({
        id: 'desktop-ipc',
        ok: false,
        error: {
          code: 'runtime_error',
          message: "Unable to find Atlas's workspace.",
          data: {
            botFailure: { code: 'groupBotWorkspaceMissing', params: { name: 'Atlas' } },
            botId: 'bot-atlas'
          }
        },
        _meta: { runtimeId: 'runtime-1' }
      }),
      { editing: true, soleSelection: true }
    )
    expect(soleEdit).toEqual({
      kind: 'member',
      heading: "Couldn't save group",
      body: "Unable to find Atlas's workspace. Choose another bot."
    })

    // Older hosts send a bare unclassified refusal without botFailure; never claim Claude started.
    const legacyUnclassified = botGroupSaveError(
      new RuntimeRpcCallError({
        id: 'desktop-ipc',
        ok: false,
        error: {
          code: 'runtime_error',
          message: "Claude couldn't start. Start a new chat to continue.",
          data: { refusal: { code: 'structured_agent_session_unsupported' } }
        },
        _meta: { runtimeId: 'runtime-1' }
      }),
      { editing: false, soleSelection: false }
    )
    expect(legacyUnclassified).toEqual({
      kind: 'member',
      heading: "Couldn't create group",
      body: 'Unable to set up a selected bot for this group.'
    })
  })

  it('preserves RemoteComputerRefusal messages on the existing plain error path', () => {
    const remoteError = new RuntimeRpcCallError({
      id: 'desktop-ipc',
      ok: false,
      error: {
        code: 'runtime_error',
        message: "Couldn't reach Studio Mac. It timed out."
      },
      _meta: { runtimeId: 'runtime-1' }
    })

    expect(botGroupSaveError(remoteError, { editing: false, soleSelection: false })).toEqual({
      kind: 'plain',
      message: "Couldn't reach Studio Mac. It timed out."
    })
  })
})
