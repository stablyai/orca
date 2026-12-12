import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_COMPOSIO_HANDLERS } from './bot-composio'

function createContext(flags: Record<string, string | boolean>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'bots.composio.setup') {
        return { ok: true, result: { card: 'app', message: 'Posted setup card.' } }
      }
      return { ok: true, result: { message: 'Posted events card.' } }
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

describe('bot composio CLI flag validation', () => {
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
  ])(
    'rejects blank --config (%s) on bot composio events instead of dropping or forwarding it',
    async (_label, config) => {
      const { ctx, calls } = createContext({
        hook: 'hk_1',
        trigger: 'GITHUB_COMMIT_EVENT',
        config
      })
      await expect(BOT_COMPOSIO_HANDLERS['bot composio events'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --config')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --app (%s) on bot composio setup instead of dropping or forwarding it',
    async (_label, app) => {
      const { ctx, calls } = createContext({ app })
      await expect(BOT_COMPOSIO_HANDLERS['bot composio setup'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --app')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --name (%s) on bot composio setup instead of dropping or forwarding it',
    async (_label, name) => {
      const { ctx, calls } = createContext({ app: 'notion', name })
      await expect(BOT_COMPOSIO_HANDLERS['bot composio setup'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --name')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it('forwards valid --config on bot composio events and omits it when absent', async () => {
    const withConfig = createContext({
      hook: 'hk_1',
      trigger: 'GITHUB_COMMIT_EVENT',
      config: '{"repo":"stablyai/orca"}'
    })
    await BOT_COMPOSIO_HANDLERS['bot composio events'](withConfig.ctx)
    expect(withConfig.calls).toEqual([
      {
        method: 'bots.composio.events',
        params: {
          callerSessionId: 'orca_session_id:test-bot-chat',
          hookId: 'hk_1',
          trigger: 'GITHUB_COMMIT_EVENT',
          config: '{"repo":"stablyai/orca"}'
        }
      }
    ])

    const withoutConfig = createContext({
      hook: 'hk_1',
      trigger: 'GITHUB_COMMIT_EVENT'
    })
    await BOT_COMPOSIO_HANDLERS['bot composio events'](withoutConfig.ctx)
    expect(withoutConfig.calls).toEqual([
      {
        method: 'bots.composio.events',
        params: {
          callerSessionId: 'orca_session_id:test-bot-chat',
          hookId: 'hk_1',
          trigger: 'GITHUB_COMMIT_EVENT'
        }
      }
    ])
  })

  it('forwards valid --app and --name on bot composio setup and omits them when absent', async () => {
    const withFlags = createContext({ app: 'notion', name: 'Notion' })
    await BOT_COMPOSIO_HANDLERS['bot composio setup'](withFlags.ctx)
    expect(withFlags.calls).toEqual([
      {
        method: 'bots.composio.setup',
        params: {
          callerSessionId: 'orca_session_id:test-bot-chat',
          app: 'notion',
          name: 'Notion'
        }
      }
    ])

    const withoutFlags = createContext({})
    await BOT_COMPOSIO_HANDLERS['bot composio setup'](withoutFlags.ctx)
    expect(withoutFlags.calls).toEqual([
      {
        method: 'bots.composio.setup',
        params: {
          callerSessionId: 'orca_session_id:test-bot-chat'
        }
      }
    ])
  })
})
