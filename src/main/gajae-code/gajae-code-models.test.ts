import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import { acpWireValue, listsEveryAcpModel } from '../acp/options/acp-model-menu'
import { applyAcpSessionOption } from '../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { grantAgentDefaultModelConsent } from '../native-chat/agent-session-wire/options/agent-default-model-consents'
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
    expect(wrote).toEqual(['openai/gpt', 'gajae-code/team/b', 'gajae-code/late'])
    // An agreement for one model covers no other.
    grantAgentDefaultModelConsent('s', 'openai/gpt')
    await expect(apply('openai/other')).rejects.toThrow('needs your confirmation')
    await expect(apply('openai/gpt')).rejects.toThrow('needs your confirmation')
  })

  it('adds only signed-in models, from every page, to a preset menu', async () => {
    const page = (items: unknown[], cursor?: string) => ({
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
