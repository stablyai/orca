import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_LOOK_AROUND_HANDLERS } from './bot-look-around'

function createContext(flags: Record<string, string | boolean>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'bots.suggest') {
        return { ok: true, result: { suggestion: { id: 'sug_1', title: 'Check CI' } } }
      }
      return { ok: true, result: { change: 'Updated Look around.' } }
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

describe('bot look-around CLI flag validation', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --link (%s) on bot suggest instead of dropping or forwarding it',
    async (_label, link) => {
      const { ctx, calls } = createContext({
        title: 'Check CI',
        why: 'PR has failing checks',
        ask: 'Investigate the failing CI job',
        link
      })
      await expect(BOT_LOOK_AROUND_HANDLERS['bot suggest'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --link')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])(
    'rejects blank --every (%s) on bot look-around set instead of dropping or forwarding it',
    async (_label, every) => {
      const { ctx, calls } = createContext({ every })
      await expect(BOT_LOOK_AROUND_HANDLERS['bot look-around set'](ctx)).rejects.toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing value for --every')
      )
      expect(calls).toHaveLength(0)
    }
  )

  it('forwards valid --link on bot suggest and omits it when absent', async () => {
    const withLink = createContext({
      title: 'Check CI',
      why: 'PR has failing checks',
      ask: 'Investigate the failing CI job',
      link: 'https://github.com/stablyai/orca/pull/1'
    })
    await BOT_LOOK_AROUND_HANDLERS['bot suggest'](withLink.ctx)
    expect(withLink.calls).toEqual([
      {
        method: 'bots.suggest',
        params: expect.objectContaining({
          title: 'Check CI',
          why: 'PR has failing checks',
          ask: 'Investigate the failing CI job',
          link: 'https://github.com/stablyai/orca/pull/1'
        })
      }
    ])

    const withoutLink = createContext({
      title: 'Check CI',
      why: 'PR has failing checks',
      ask: 'Investigate the failing CI job'
    })
    await BOT_LOOK_AROUND_HANDLERS['bot suggest'](withoutLink.ctx)
    expect(withoutLink.calls[0]?.params).not.toHaveProperty('link')
  })

  it('forwards valid --every and keeps empty --focus clearing on look-around set', async () => {
    const { ctx, calls } = createContext({ every: 'mornings', focus: '' })
    await BOT_LOOK_AROUND_HANDLERS['bot look-around set'](ctx)
    expect(calls).toEqual([
      {
        method: 'bots.lookAround.set',
        params: expect.objectContaining({
          every: 'mornings',
          focus: ''
        })
      }
    ])
  })
})
