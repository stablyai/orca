import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_CONNECTORS_HANDLERS } from './bot-connectors'

function createContext(flags: Record<string, string | boolean>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'bots.connectors') {
        return { ok: true, result: { botName: 'helper', connectors: [] } }
      }
      return { ok: true, result: { offered: true, message: 'Offered connector.' } }
    })
  } as unknown as HandlerContext['client']

  return {
    calls,
    ctx: {
      client,
      flags: new Map(Object.entries(flags)),
      json: true,
      cwd: process.cwd(),
      positionals: []
    } as unknown as HandlerContext
  }
}

describe('bot connectors CLI flag validation', () => {
  const previousSessionId = process.env[ORCA_AGENT_SESSION_ID_ENV]

  beforeEach(() => {
    process.env[ORCA_AGENT_SESSION_ID_ENV] = 'orca_session_id:test-bot-chat'
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    if (previousSessionId === undefined) {
      delete process.env[ORCA_AGENT_SESSION_ID_ENV]
    } else {
      process.env[ORCA_AGENT_SESSION_ID_ENV] = previousSessionId
    }
    vi.restoreAllMocks()
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects blank --offer (%s) instead of listing connectors', async (_label, offer) => {
    const { ctx, calls } = createContext({ offer })
    await expect(BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --offer')
    )
    expect(calls).toHaveLength(0)
  })

  it('rejects blank --offer even when --workspace is also passed', async () => {
    const { ctx, calls } = createContext({ offer: '', workspace: 'acme' })
    await expect(BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --offer')
    )
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --workspace (%s) with --offer instead of dropping or forwarding it',
    async (_label, workspace) => {
      const { ctx, calls } = createContext({ offer: 'slack', workspace })
      await expect(BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --workspace')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --workspace (%s) without --offer instead of listing connectors',
    async (_label, workspace) => {
      const { ctx, calls } = createContext({ workspace })
      await expect(BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --workspace')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it('lists connectors when neither --offer nor --workspace is passed', async () => {
    const { ctx, calls } = createContext({})
    await BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)
    expect(calls).toEqual([
      {
        method: 'bots.connectors',
        params: { callerSessionId: 'orca_session_id:test-bot-chat' }
      }
    ])
  })

  it('forwards valid --offer and --workspace values', async () => {
    const { ctx, calls } = createContext({ offer: 'slack', workspace: 'acme' })
    await BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)
    expect(calls).toEqual([
      {
        method: 'bots.connector.offer',
        params: {
          callerSessionId: 'orca_session_id:test-bot-chat',
          source: 'slack',
          workspace: 'acme'
        }
      }
    ])
  })

  it('rejects --workspace without --offer', async () => {
    const { ctx, calls } = createContext({ workspace: 'acme' })
    await expect(BOT_CONNECTORS_HANDLERS['bot connectors'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', '--workspace goes with --offer.')
    )
    expect(calls).toHaveLength(0)
  })
})
