import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import { botRosterFields } from '../../shared/bot-roster'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_MODEL_HANDLERS, formatBotModel, launchWithModel } from './bot-model'

const MODELS: AgentSessionModelOption[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  },
  {
    id: 'gemini-4-hydrogen-medium',
    label: 'Gemini 4 Hydrogen Medium',
    isDefault: true,
    efforts: []
  }
]

const bot = (launch?: BotLaunch) => ({
  id: 'scout',
  name: 'Scout',
  agent: 'claude' as const,
  ...(launch ? { launch } : {})
})

function run(
  command: 'bot model set' | 'bot model get',
  flags: Record<string, string | boolean>,
  options: {
    bots?: ReturnType<typeof bot>[]
    models?: AgentSessionModelOption[] | null
    catalogThrows?: boolean
  } = {}
) {
  const updates: unknown[] = []
  const bots = options.bots ?? [bot({ model: 'claude-opus-5-5', options: { effort: 'low' } })]
  const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'bots.list') {
      return { result: { bots, threadReplies: false } }
    }
    if (method === 'agentSession.modelCatalog') {
      if (options.catalogThrows || options.models === null) {
        throw new Error('method_not_found')
      }
      return {
        result: { origin: 'probe', models: options.models ?? MODELS, fetchedAt: 0 }
      }
    }
    if (method === 'bots.update') {
      updates.push(params)
      return { result: { bot: bots[0] } }
    }
    throw new Error(`unexpected method ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  const ctx = {
    flags: new Map(Object.entries(flags)),
    client: { call },
    json: true
  } as unknown as HandlerContext
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return { done: BOT_MODEL_HANDLERS[command]!(ctx), call, updates }
}

describe('launchWithModel', () => {
  it('starts a new model options afresh and keeps them for the same model', () => {
    const previous = { model: 'claude-opus-5-5', options: { effort: 'low', fastMode: 'true' } }
    expect(launchWithModel(previous, 'claude-opus-5-5', undefined)).toEqual(previous)
    expect(launchWithModel(previous, 'gemini-4-hydrogen-medium', undefined)).toEqual({
      model: 'gemini-4-hydrogen-medium'
    })
    expect(launchWithModel(previous, 'gemini-4-hydrogen-medium', 'high')).toEqual({
      model: 'gemini-4-hydrogen-medium',
      options: { effort: 'high' }
    })
  })

  it('names the chat default when no launch is set', () => {
    expect(formatBotModel('Scout', undefined)).toBe('Scout: model the chat default')
    expect(formatBotModel('Scout', { model: 'x', options: { effort: 'low' } })).toBe(
      'Scout: model x (effort low)'
    )
  })

  it('carries the launch in a bot list row, for scripts', () => {
    const row = botRosterFields({
      ...bot({ model: 'claude-opus-5-5', options: { effort: 'low' } }),
      paused: false,
      slack: null,
      slackApps: [],
      linear: null,
      linearWorkspaces: [],
      github: null
    })
    expect(row.launch).toEqual({ model: 'claude-opus-5-5', options: { effort: 'low' } })
    expect(
      'launch' in
        botRosterFields({
          ...bot(),
          paused: false,
          slack: null,
          slackApps: [],
          linear: null,
          linearWorkspaces: [],
          github: null
        })
    ).toBe(false)
  })
})

describe('orca bot model', () => {
  it('sets a raw model id when the host has no catalog', async () => {
    const { done, updates } = run(
      'bot model set',
      { bot: 'Scout', model: 'some-custom-model', effort: 'high' },
      { catalogThrows: true }
    )
    await done
    expect(updates).toEqual([
      {
        botId: 'scout',
        updates: { launch: { model: 'some-custom-model', options: { effort: 'high' } } }
      }
    ])
  })

  it('resolves a friendly label to the listed id and checks the effort', async () => {
    const { done, updates } = run('bot model set', {
      bot: 'Scout',
      model: 'Opus 5.5',
      effort: 'high'
    })
    await done
    expect(updates).toEqual([
      {
        botId: 'scout',
        updates: { launch: { model: 'claude-opus-5-5', options: { effort: 'high' } } }
      }
    ])
  })

  it('refuses an unknown bot', async () => {
    const { done } = run('bot model set', { bot: 'Nobody', model: 'claude-opus-5-5' }, { bots: [] })
    await expect(done).rejects.toThrow('No bot named Nobody')
  })

  it('refuses an unknown model, naming the closest listed ones', async () => {
    const { done, updates } = run('bot model set', {
      bot: 'Scout',
      model: 'claude-opus-5'
    })
    await expect(done).rejects.toThrow(/Unknown model "claude-opus-5".*claude-opus-5-5/)
    expect(updates).toEqual([])
  })

  it('matches an explicit context window exactly, never the plain id', async () => {
    const variants: AgentSessionModelOption[] = [
      { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: false, efforts: [] },
      {
        id: 'claude-opus-5-5[1m]',
        label: 'Opus 5.5 (1M context)',
        isDefault: false,
        efforts: []
      }
    ]
    const prior = [bot({ model: 'claude-opus-5-5' })]
    const variant = run(
      'bot model set',
      { bot: 'Scout', model: 'claude-opus-5-5[1m]' },
      { models: variants, bots: prior }
    )
    await variant.done
    expect(variant.updates).toEqual([
      { botId: 'scout', updates: { launch: { model: 'claude-opus-5-5[1m]' } } }
    ])
    const plain = run(
      'bot model set',
      { bot: 'Scout', model: 'claude-opus-5-5' },
      { models: variants, bots: prior }
    )
    await plain.done
    expect(plain.updates).toEqual([
      { botId: 'scout', updates: { launch: { model: 'claude-opus-5-5' } } }
    ])
  })

  it('keeps a supplied effort when the model\u2019s effort choices are unknown', async () => {
    const unknown: AgentSessionModelOption[] = [
      { id: 'mystery-model', label: 'Mystery', isDefault: false, efforts: [], effortsKnown: false }
    ]
    const { done, updates } = run(
      'bot model set',
      { bot: 'Scout', model: 'mystery-model', effort: 'high' },
      { models: unknown, bots: [bot()] }
    )
    await done
    expect(updates).toEqual([
      {
        botId: 'scout',
        updates: { launch: { model: 'mystery-model', options: { effort: 'high' } } }
      }
    ])
  })

  it('refuses an effort for a model that has no effort setting', async () => {
    const { done } = run('bot model set', {
      bot: 'Scout',
      model: 'gemini-4-hydrogen-medium',
      effort: 'high'
    })
    await expect(done).rejects.toThrow('has no effort setting')
  })

  it('refuses an effort the model does not list', async () => {
    const { done } = run('bot model set', {
      bot: 'Scout',
      model: 'claude-opus-5-5',
      effort: 'extreme'
    })
    await expect(done).rejects.toThrow('Choose one of: low, high')
  })

  it('prints the current launch for get', async () => {
    const { done } = run('bot model get', { bot: 'Scout' })
    await done
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify(
        {
          id: 'local',
          ok: true,
          result: {
            bot: 'Scout',
            launch: { model: 'claude-opus-5-5', options: { effort: 'low' } }
          },
          _meta: { runtimeId: 'local' }
        },
        null,
        2
      )
    )
  })
})
