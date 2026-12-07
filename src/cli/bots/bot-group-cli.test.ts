import { afterEach, describe, expect, it, vi } from 'vitest'
import { GROUP_HANDLERS } from './bot-group-cli'
import type { HandlerContext } from '../dispatch/dispatch'

function makeContext(
  flags: Record<string, string | boolean>,
  responses: Record<string, unknown>,
  json = true
): { context: HandlerContext; calls: { method: string; params: unknown }[] } {
  const calls: { method: string; params: unknown }[] = []
  const client = {
    isRemote: false,
    call: vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params })
      if (!(method in responses)) {
        throw new Error(`Unexpected RPC ${method}`)
      }
      return { ok: true, result: responses[method] }
    })
  }
  return {
    calls,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the subset of HandlerContext fields read by GROUP_HANDLERS['group model'].
    context: {
      flags: new Map(Object.entries(flags)),
      client,
      json,
      args: [],
      cwd: '/'
    } as unknown as HandlerContext
  }
}

describe('orca group model', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists, sets, and resets per-bot models in a group by name', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const group = { id: 'grp-1', name: 'Engineering' }
    const modelsResult = {
      groupId: 'grp-1',
      groupName: 'Engineering',
      threadId: null,
      members: [
        {
          botId: 'bot-adrian',
          botName: 'Adrian',
          agent: 'opencode',
          sessionId: 'bot-group-member-adrian',
          overrideModel: null,
          botModel: 'nvidia/nemotron-3-ultra-550b',
          sessionModel: 'nvidia/nemotron-3-ultra-550b',
          effectiveModel: 'nvidia/nemotron-3-ultra-550b',
          source: 'bot'
        },
        {
          botId: 'bot-pepe',
          botName: 'Pepe',
          agent: 'opencode',
          sessionId: 'bot-group-member-pepe',
          overrideModel: null,
          botModel: null,
          sessionModel: 'big-pickle',
          effectiveModel: 'big-pickle',
          source: 'default'
        }
      ]
    }

    const setCtx = makeContext(
      { group: 'engineering', bot: 'pepe', model: 'kimi/kimi-k3.1-pro' },
      {
        'bots.groups.list': { groups: [group] },
        'bots.groups.models': modelsResult,
        'bots.groups.setModel': {
          group,
          member: {
            botId: 'bot-pepe',
            sessionId: 'bot-group-member-pepe',
            model: 'kimi/kimi-k3.1-pro'
          },
          effectiveModel: 'kimi/kimi-k3.1-pro',
          source: 'group'
        }
      },
      false
    )
    await GROUP_HANDLERS['group model'](setCtx.context)
    expect(setCtx.calls).toContainEqual({
      method: 'bots.groups.setModel',
      params: { groupId: 'grp-1', botId: 'bot-pepe', model: 'kimi/kimi-k3.1-pro' }
    })
    expect(log).toHaveBeenCalledWith('Set Pepe in Engineering to kimi/kimi-k3.1-pro.')

    const resetCtx = makeContext(
      { group: 'grp-1', bot: 'Pepe', reset: true },
      {
        'bots.groups.list': { groups: [group] },
        'bots.groups.models': modelsResult,
        'bots.groups.setModel': {
          group,
          member: { botId: 'bot-pepe', sessionId: 'bot-group-member-pepe' },
          effectiveModel: 'big-pickle',
          source: 'default'
        }
      },
      false
    )
    await GROUP_HANDLERS['group model'](resetCtx.context)
    expect(resetCtx.calls).toContainEqual({
      method: 'bots.groups.setModel',
      params: { groupId: 'grp-1', botId: 'bot-pepe', model: null }
    })
    expect(log).toHaveBeenCalledWith('Reset Pepe in Engineering to big-pickle [inherited default].')
  })

  it('rejects conflicting flags and requires --bot or --all in multi-bot groups', async () => {
    const conflict = makeContext({ group: 'eng', model: 'm1', reset: true }, {})
    await expect(GROUP_HANDLERS['group model'](conflict.context)).rejects.toThrow(
      'Use either --model or --reset, not both'
    )

    const ambiguousTarget = makeContext(
      { group: 'eng', model: 'm1' },
      {
        'bots.groups.list': { groups: [{ id: 'grp-1', name: 'eng' }] },
        'bots.groups.models': {
          groupId: 'grp-1',
          groupName: 'eng',
          threadId: null,
          members: [
            {
              botId: 'b1',
              botName: 'Adrian',
              agent: 'opencode',
              sessionId: 's1',
              overrideModel: null,
              botModel: null,
              sessionModel: null,
              effectiveModel: null,
              source: 'agent-default'
            },
            {
              botId: 'b2',
              botName: 'Pepe',
              agent: 'opencode',
              sessionId: 's2',
              overrideModel: null,
              botModel: null,
              sessionModel: null,
              effectiveModel: null,
              source: 'agent-default'
            }
          ]
        }
      }
    )
    await expect(GROUP_HANDLERS['group model'](ambiguousTarget.context)).rejects.toThrow(
      'Pass --bot <name|id> or --all'
    )
  })

  it('rejects empty values for --bot, --model, and --thread flags', async () => {
    await expect(
      GROUP_HANDLERS['group model'](makeContext({ group: 'eng', thread: '' }, {}).context)
    ).rejects.toThrow('Missing value for --thread')
    await expect(
      GROUP_HANDLERS['group model'](makeContext({ group: 'eng', bot: '' }, {}).context)
    ).rejects.toThrow('Missing value for --bot')
    await expect(
      GROUP_HANDLERS['group model'](makeContext({ group: 'eng', model: '' }, {}).context)
    ).rejects.toThrow('Missing value for --model')
  })
})
