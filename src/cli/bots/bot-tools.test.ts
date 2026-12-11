import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_COMMAND_SPECS } from '../specs/bot'
import { BOT_TOOLS_HANDLERS } from './bot-tools'

beforeEach(() => {
  vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orca bot tools add --icon', () => {
  it('registers --icon on the bot tools add command spec', () => {
    const spec = BOT_COMMAND_SPECS.find((entry) => entry.path.join(' ') === 'bot tools add')
    expect(spec?.allowedFlags).toContain('icon')
    expect(spec?.usage).toContain('--icon <url|name>')
  })

  it('forwards --icon in the bots.tools.add RPC payload when provided', async () => {
    const calls: { method: string; params: unknown }[] = []
    const call = async (method: string, params: unknown) => {
      calls.push({ method, params })
      return {
        result: {
          tool: {
            name: 'my-cal',
            detail: 'https://mcp.example.com/cal',
            remote: true,
            icon: 'calendar'
          }
        }
      }
    }

    await BOT_TOOLS_HANDLERS['bot tools add']({
      flags: new Map<string, string | boolean>([
        ['source', 'https://mcp.example.com/cal'],
        ['name', 'my-cal'],
        ['icon', 'calendar']
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only invokes client.call.
      client: { call } as never,
      cwd: '/',
      json: true,
      rawArgs: []
    })

    expect(calls).toEqual([
      {
        method: 'bots.tools.add',
        params: {
          callerSessionId: 'session-1',
          source: 'https://mcp.example.com/cal',
          name: 'my-cal',
          icon: 'calendar'
        }
      }
    ])
  })

  it('omits icon when --icon is not provided', async () => {
    const calls: { method: string; params: unknown }[] = []
    const call = async (method: string, params: unknown) => {
      calls.push({ method, params })
      return {
        result: {
          tool: {
            name: 'my-cal',
            detail: 'https://mcp.example.com/cal',
            remote: true
          }
        }
      }
    }

    await BOT_TOOLS_HANDLERS['bot tools add']({
      flags: new Map<string, string | boolean>([['source', 'https://mcp.example.com/cal']]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only invokes client.call.
      client: { call } as never,
      cwd: '/',
      json: true,
      rawArgs: []
    })

    expect(calls).toEqual([
      {
        method: 'bots.tools.add',
        params: {
          callerSessionId: 'session-1',
          source: 'https://mcp.example.com/cal'
        }
      }
    ])
  })
})
