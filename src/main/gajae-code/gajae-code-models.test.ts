import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import { acpWireValue, listsEveryAcpModel } from '../acp/options/acp-model-menu'
import { applyAcpSessionOption } from '../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { prepareAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { grantAgentDefaultModelConsent } from '../native-chat/agent-session-wire/options/agent-default-model-consents'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { GAJAE_CODE_ACP_DIALECT } from './gajae-code-acp-dialect'
import { listGajaeCodeModels } from './gajae-code-models'

const modelOption = (name: 'Model' | 'Preset', current: string, values: string[]) =>
  ({
    id: 'model',
    name,
    category: 'model',
    type: 'select',
    currentValue: current,
    options: [...new Set([current, ...values])].map((value) => ({ value, name: value }))
  }) satisfies SessionConfigOption

const session = (option: SessionConfigOption): AcpStructuredOptions => {
  const options = new AcpStructuredOptions(GAJAE_CODE_ACP_DIALECT)
  options.adoptSession({ configOptions: [option] })
  return options
}

/** What a pick sends, or null when the session already runs it. */
const sent = (options: AcpStructuredOptions, value: string): string | null => {
  const write = options.write('model', value)
  if (write?.method !== 'config' || options.adoptSatisfiedWrite('model', value, write)) {
    return null
  }
  return acpWireValue(options, write)
}

describe('GJC model values', () => {
  it('names a preset alike in both menus and sends the one each menu takes', () => {
    const presets = session(modelOption('Preset', 'team/a', ['plain', 'gajae-code/odd']))
    expect(presets.read().current.model).toBe('gajae-code/team/a')
    expect(sent(presets, 'gajae-code/team/a')).toBeNull()
    expect(sent(presets, 'team/a')).toBeNull()
    expect(sent(presets, 'gajae-code/plain')).toBe('plain')
    // The user's own id may start like the prefix.
    expect(sent(presets, 'gajae-code/gajae-code/odd')).toBe('gajae-code/odd')
    expect(sent(presets, 'openai/gpt')).toBe('openai/gpt')

    const models = session(modelOption('Model', 'openai/gpt', ['gajae-code/team/a', 'team/b']))
    expect(sent(models, 'team/a')).toBe('gajae-code/team/a')
    expect(sent(models, 'gajae-code/team/a')).toBe('gajae-code/team/a')
    expect(sent(models, 'team/b')).toBe('team/b')
    expect(sent(models, 'unknown')).toBe('unknown')
  })

  it('restores the running concrete model after a definitive GJC -32602 rejection, but not a transport fault', async () => {
    const previous = 'openai/previous'
    const selected = 'openai/selected'
    const options = session(modelOption('Model', previous, [selected]))
    options.adoptLaunchModel(previous)
    const writes: string[] = []
    const attempt = async (fault: 'rejected' | 'transport') => {
      const sessionId = `restore-${fault}`
      await prepareAcpMessageOptions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only spec and options before any model write.
        { spec: { agent: 'gajae-code', dialect: GAJAE_CODE_ACP_DIALECT }, options } as never,
        { model: selected },
        (key, value) =>
          applyAcpSessionOption(
            {
              sessionId,
              spec: { agent: 'gajae-code' },
              options,
              connection: {
                setConfigOption: async (_id, wire) => {
                  writes.push(String(wire))
                  throw fault === 'rejected'
                    ? new AcpAgentError(-32602, 'invalid_params')
                    : new AcpAgentError(-32603, 'internal error')
                },
                setModel: async () => ({})
              }
            },
            { key, value },
            { agent: 'gajae-code', timeoutMs: 1_000 }
          ),
        () => true
      )
    }
    grantAgentDefaultModelConsent('restore-rejected', selected)
    await expect(attempt('rejected')).rejects.toThrow(AgentSessionOptionRejectedError)
    expect(writes).toEqual([selected])
    expect(options.appliedInput.get('model')).toBe(previous)
    let laterWrites = 0
    await expect(
      prepareAcpMessageOptions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only spec and options when the model already runs.
        { spec: { agent: 'gajae-code', dialect: GAJAE_CODE_ACP_DIALECT }, options } as never,
        { model: previous },
        async () => {
          laterWrites += 1
        },
        () => true
      )
    ).resolves.toMatchObject({ applied: true, confirmedModel: previous })
    expect(laterWrites).toBe(0)

    grantAgentDefaultModelConsent('restore-transport', selected)
    await expect(attempt('transport')).rejects.toThrow(AgentSessionOptionRejectedError)
    expect(writes).toEqual([selected, selected])
    expect(options.appliedInput.get('model')).toBeUndefined()
    expect(options.matchesNativeRestoredOption('model', previous)).toBe(false)
  })

  it('prefers a canonical full-list id over bare alias rewriting when a preset name collides', () => {
    const models = session(modelOption('Model', 'openai/gpt', ['gajae-code/gajae-code/odd']))
    models.fullModelList = [
      { id: 'gajae-code/odd', label: 'Odd', isDefault: false, efforts: [] },
      { id: 'gajae-code/gajae-code/odd', label: 'Nested Odd', isDefault: false, efforts: [] }
    ]
    expect(sent(models, 'gajae-code/odd')).toBe('gajae-code/odd')
  })

  it('writes a model GJC saves as its default once per agreement, and presets freely', async () => {
    const presets = modelOption('Preset', 'team/a', ['team/b'])
    const options = session(presets)
    const wrote: string[] = []
    const apply = (value: string) =>
      applyAcpSessionOption(
        {
          sessionId: 's',
          spec: { agent: 'gajae-code' },
          options,
          connection: {
            setConfigOption: async (_id, value) => {
              const wire = String(value)
              wrote.push(wire)
              return {
                configOptions: [
                  wire.startsWith('openai/')
                    ? modelOption('Model', wire, ['gajae-code/team/a', 'gajae-code/team/b'])
                    : modelOption('Preset', wire.replace('gajae-code/', ''), ['team/a', 'team/b'])
                ]
              }
            },
            setModel: async () => ({})
          }
        },
        { key: 'model', value },
        { agent: 'gajae-code', timeoutMs: 1000 }
      )
    await expect(apply('openai/gpt')).rejects.toThrow('needs your confirmation')
    expect(wrote).toEqual([])
    grantAgentDefaultModelConsent('s', 'openai/gpt')
    await apply('openai/gpt')
    await apply('openai/gpt')
    await apply('gajae-code/team/b')
    await expect(apply('openai/gpt')).rejects.toThrow('needs your confirmation')
    // Available only since the menu was made; without the prefix the value may name a model.
    await apply('gajae-code/late')
    await expect(apply('late')).resolves.toBeDefined()
    await expect(apply('unlisted')).rejects.toThrow('needs your confirmation')
    await expect(apply('pi/executor')).rejects.toThrow('needs your confirmation')
    expect(wrote).toEqual(['openai/gpt', 'gajae-code/team/b', 'gajae-code/late'])
    // An agreement for one model covers no other.
    grantAgentDefaultModelConsent('s', 'openai/gpt')
    await expect(apply('openai/other')).rejects.toThrow('needs your confirmation')
    await expect(apply('openai/gpt')).rejects.toThrow('needs your confirmation')
  })

  it.each(['confirmed', 'different-model', 'cancelled'] as const)(
    'keeps one GJC default-model consent across a busy refusal: %s',
    async (outcome) => {
      const fallback = 'openai/previous'
      const model = 'openai/selected'
      const options = session(modelOption('Model', fallback, [model]))
      const signal = new AbortController()
      const writes: string[] = []
      const sessionId = `busy-model-${outcome}`
      const apply = () =>
        applyAcpSessionOption(
          {
            sessionId,
            spec: { agent: 'gajae-code' },
            options,
            connection: {
              setConfigOption: async (_id, value, _meta, received) => {
                writes.push(String(value))
                if (writes.length === 1) {
                  if (outcome === 'cancelled') {
                    setImmediate(() => signal.abort(new Error('user cancelled model pick')))
                  }
                  throw new AcpAgentError(-32901, 'The session is busy.', {
                    reason: 'session_busy'
                  })
                }
                const reply = {
                  configOptions: [
                    modelOption('Model', outcome === 'confirmed' ? model : fallback, [model])
                  ]
                }
                received?.(reply)
                return reply
              },
              setModel: async () => ({})
            }
          },
          { key: 'model', value: model },
          { agent: 'gajae-code', timeoutMs: 5_000, signal: signal.signal }
        )
      await expect(apply()).rejects.toThrow('needs your confirmation')
      expect(writes).toEqual([])
      grantAgentDefaultModelConsent(sessionId, model)
      if (outcome === 'confirmed') {
        await expect(apply()).resolves.toMatchObject({ model })
      } else {
        await expect(apply()).rejects.toThrow(
          outcome === 'cancelled' ? 'user cancelled model pick' : 'could not be confirmed'
        )
        await options.whenControlsSettle()
        expect(options.currentModel()).toBe(fallback)
        await expect(apply()).rejects.toThrow('needs your confirmation')
      }
      expect(writes).toEqual(outcome === 'cancelled' ? [model] : [model, model])
    }
  )

  it('reports a GJC query refusal instead of decoding it as a page, without retrying', async () => {
    const requests: unknown[] = []
    const request = async (_method: string, params: unknown) => {
      requests.push(params)
      return {
        ok: false,
        error: {
          code: 'internal',
          message: 'SDK session attachment is unavailable: session not published.'
        }
      }
    }
    await expect(listGajaeCodeModels(request, 's')).rejects.toThrow(
      'GJC models.list refused (internal): SDK session attachment is unavailable: session not published.'
    )
    expect(requests).toEqual([{ sessionId: 's', query: 'models.list' }])
  })

  it('propagates a transport failure without listing or retrying other resources', async () => {
    const requests: unknown[] = []
    const failure = new AcpAgentError(-32603, 'Fixture ACP request failed')
    await expect(
      listGajaeCodeModels(async (_method, params) => {
        requests.push(params)
        throw failure
      }, 's')
    ).rejects.toBe(failure)
    expect(requests).toEqual([{ sessionId: 's', query: 'models.list' }])
  })

  it('does not turn a malformed or missing catalog into a successful empty listing', async () => {
    await expect(listGajaeCodeModels(async () => ({ ok: true }), 's')).rejects.toThrow('page')
  })

  it('adds only signed-in models, from every page, to a preset menu', async () => {
    const page = (items: unknown[], cursor?: string) => ({
      ok: true,
      page: { items, complete: !cursor, ...(cursor ? { continuationCursor: cursor } : {}) }
    })
    const model = (provider: string, id: string) => ({
      provider,
      id,
      name: id,
      thinking: { validLevels: ['off', 'low'] }
    })
    const methods = new Set<string>()
    const listed = await listGajaeCodeModels(async (method, params) => {
      methods.add(method)
      const { query, cursor } = z
        .object({ query: z.string(), cursor: z.string().optional() })
        .parse(params)
      return query === 'models.list'
        ? cursor
          ? page([model('openai', 'gpt'), model('team', 'a')])
          : page([model('gajae-code', 'team/a'), model('signed-out', 'x')], 'next')
        : query === 'providers.list/active'
          ? page([{ provider: 'openai' }, { provider: 'team' }])
          : page([
              { id: 'team/a', displayName: 'Team A' },
              { id: 'gone', available: false }
            ])
    }, 's')
    // `team/a` is also a preset, and GJC would run that one.
    expect(listed.map(({ id }) => id)).toEqual(['gajae-code/team/a', 'openai/gpt'])
    expect(listed[1]?.efforts.map(({ value }) => value)).toEqual(['off', 'low'])
    expect(listed.map(({ savesAgentDefault }) => savesAgentDefault)).toEqual([undefined, true])
    expect([...methods]).toEqual(['_gjc/sdk/query'])

    const options = session(modelOption('Preset', 'team/a', []))
    expect(listsEveryAcpModel(options)).toBe(false)
    options.fullModelList = listed
    expect(options.read().models.map(({ id }) => id)).toEqual(['gajae-code/team/a', 'openai/gpt'])
  })
})
