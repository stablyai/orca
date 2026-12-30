import { describe, expect, it } from 'vitest'
import {
  agentPickerQueryNamesOtherAgent,
  filterAgentPickerEntries,
  searchAgentPickerModels
} from './agent-launch-picker-search'
import type { AgentPickerEntry, AgentPickerModel } from './agent-launch-picker'
import { orderAgentPickerAgentRows } from './agent-launch-picker-priority'
import type { TuiAgent } from '../catalog/tui-agent'

const model = (id: string, label: string, extra: Partial<AgentPickerModel> = {}) => ({
  id,
  label,
  isDefault: false,
  efforts: [],
  ...extra
})

function entry(
  agent: TuiAgent,
  label: string,
  models: ReturnType<typeof model>[]
): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [{ kind: 'chat', agent }],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'probe', fetchedAt: 1, models },
    catalogRead: 'settled'
  }
}

const entries: AgentPickerEntry[] = [
  entry('claude', 'Claude', [
    model('claude-opus-5-5', 'Opus 5.5'),
    model('amd-token-factory/Hy4.1-flash', 'Hy4.1 Flash'),
    model('claude-sonnet-5-5', 'Sonnet 5.5')
  ]),
  entry('antigravity', 'Antigravity', [
    model('gemini-4-neon', 'Gemini 4 Neon'),
    model('gemini-4-hydrogen', 'Gemini 4 Hydrogen')
  ]),
  entry('pi', 'Pi', [
    model('google-ai-ultra/gemini-helium', 'Gemini Helium'),
    model('anthropic/claude-sonnet-4-6', 'Claude Sonnet 4.6')
  ]),
  entry('codex', 'Codex', [model('gpt-6-astra', 'GPT-6-Astra')]),
  entry('dsh', 'DeepSeek Harness', [
    model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
    model('deepseek/deepseek-v4.1', 'DeepSeek V4.1')
  ])
]

const found = (query: string, paneAgent?: TuiAgent) =>
  searchAgentPickerModels(entries, query, undefined, paneAgent).map(
    ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
  )

const first = (query: string, paneAgent?: TuiAgent) => found(query, paneAgent)[0]

describe('model picker search', () => {
  it('matches agent aliases, model and provider in any order', () => {
    expect(filterAgentPickerEntries(entries, 'cc').map((row) => row.agent)).toEqual(['claude'])
    expect(first('claude hy amd')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('cc hy amd')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('amd hy')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('hy amd', 'antigravity')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('agy neon')).toBe('antigravity · gemini-4-neon')
    expect(first('ant neon')).toBe('antigravity · gemini-4-neon')
    expect(first('pi helium')).toBe('pi · google-ai-ultra/gemini-helium')
    expect(found('cc')).toEqual([
      'claude · claude-opus-5-5',
      'claude · amd-token-factory/Hy4.1-flash',
      'claude · claude-sonnet-5-5'
    ])
  })

  it('falls back to subsequence and typo-tolerant matching for longer queries', () => {
    expect(first('dsf')).toBe('dsh · deepseek/deepseek-v4.1-flash')
    expect(first('hymad')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('hyamd')).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(first('claude sonet')).toBe('claude · claude-sonnet-5-5')
    expect(first('hymad', 'antigravity')).toBe('claude · amd-token-factory/Hy4.1-flash')
  })

  it('keeps short queries from triggering fuzzy guesses', () => {
    expect(found('o3')).toEqual([])
    expect(found('mad')).toEqual([])
    expect(found('sf')).toEqual([])
  })

  it('keeps the active tab matches first without an agent token', () => {
    const shared: AgentPickerEntry[] = [
      entry('pi', 'Pi', [
        model('google-ai-ultra/gemini-neon', 'Gemini Neon'),
        model('google-ai-ultra/gemini-helium', 'Gemini Helium')
      ]),
      entry('antigravity', 'Antigravity', [
        model('gemini-4-neon', 'Gemini 4 Neon'),
        model('gemini-4-neonatal', 'Gemini 4 Neonatal')
      ])
    ]
    const rows = (paneAgent: TuiAgent) =>
      searchAgentPickerModels(shared, 'neon', undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('antigravity')).toEqual([
      'antigravity · gemini-4-neon',
      'antigravity · gemini-4-neonatal',
      'pi · google-ai-ultra/gemini-neon'
    ])
    expect(rows('pi')[0]).toBe('pi · google-ai-ultra/gemini-neon')
  })

  it('puts a named agent ahead of the active tab and other agents', () => {
    const shared: AgentPickerEntry[] = [
      entry('pi', 'Pi', [model('anthropic/claude-sonnet-4-6', 'Claude Sonnet 4.6')]),
      entry('claude', 'Claude', [model('claude-sonnet-5-5', 'Sonnet 5.5')]),
      entry('antigravity', 'Antigravity', [model('gemini-4-neon', 'Gemini 4 Neon')])
    ]
    const rows = (query: string, paneAgent: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('claude sonnet', 'antigravity')[0]).toBe('claude · claude-sonnet-5-5')
    expect(rows('cc sonnet', 'pi')[0]).toBe('claude · claude-sonnet-5-5')
    expect(rows('agy neon', 'pi')[0]).toBe('antigravity · gemini-4-neon')
  })

  it('ranks direct typo, split and constrained subsequence tiers without inversions', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [
        model('claude-sonnet-5-5', 'Sonnet 5.5'),
        model('solar/net-1', 'Solar Net 1'),
        model('openrouter/deepseek-r1:free', 'DeepSeek R1'),
        model('deep/se-model', 'Deep Se Model'),
        model('openrouter/anthropic/claude-sonnet-4-fast', 'Claude Sonnet 4 Fast')
      ]),
      entry('dsh', 'DeepSeek Harness', [
        model('deepseek/deepseek-v4.1', 'DeepSeek V4.1'),
        model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ])
    ]
    const rows = (query: string) =>
      searchAgentPickerModels(shared, query).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('sonet')[0]).toBe('claude · claude-sonnet-5-5')
    expect(rows('deepsek')[0]).toBe('claude · openrouter/deepseek-r1:free')
    expect(rows('dsf')[0]).toBe('dsh · deepseek/deepseek-v4.1-flash')
    expect(rows('dsf')).not.toContain('claude · openrouter/anthropic/claude-sonnet-4-fast')
    const llama = [entry('claude', 'Claude', [model('meta-llama/llama-3-coder', 'Llama 3 Coder')])]
    expect(searchAgentPickerModels(llama, 'mad')).toEqual([])
    const prefixed = [
      entry('dsh', 'DeepSeek Harness', [
        model('default-provider/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ])
    ]
    expect(searchAgentPickerModels(prefixed, 'dsf').map((row) => row.model.id)).toEqual([
      'default-provider/deepseek-v4.1-flash'
    ])
  })

  it('does not flood unrelated agents on three-letter queries', () => {
    const shared: AgentPickerEntry[] = [
      entry('antigravity', 'Antigravity', [model('gemini-4-neon', 'Gemini 4 Neon')]),
      entry('amp', 'Amp', [model('amp-model', 'Amp Model')]),
      entry('dsh', 'DeepSeek Harness', [model('deepseek/deepseek-v4.1', 'DeepSeek V4.1')])
    ]
    for (const query of ['art', 'and', 'app', 'ash']) {
      expect(searchAgentPickerModels(shared, query)).toEqual([])
    }
  })

  it('keeps three-letter abbreviations off real provider model ids', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [
        model('amd-token-factory/GLM-5.3-Flash', 'GLM 5.3 Flash'),
        model('amd-token-factory/DeepSeek-V4.1-Flash', 'DeepSeek V4.1 Flash'),
        model('amd-token-factory/Hy4.1-flash', 'Hy4.1 Flash')
      ]),
      entry('dsh', 'DeepSeek Harness', [
        model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ])
    ]
    expect(searchAgentPickerModels(shared, 'and')).toEqual([])
    expect(searchAgentPickerModels(shared, 'dsf')[0].model.id).toBe('deepseek/deepseek-v4.1-flash')
  })

  it('matches three-letter initials past mid-word decoys', () => {
    const shared: AgentPickerEntry[] = [
      entry('antigravity', 'Antigravity', [
        model('gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite'),
        model('gemini-3.5-flash', 'Gemini 3.5 Flash'),
        model('gemini-4-neon', 'Gemini 4 Neon')
      ]),
      entry('dsh', 'DeepSeek Harness', [
        model('deepseek/deepseek-v4.1-flash-lite', 'DeepSeek V4.1 Flash Lite'),
        model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ])
    ]
    const rows = (query: string) =>
      searchAgentPickerModels(shared, query).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    // `gfl` must skip the `l` inside Flash and take the `l` that starts Lite.
    expect(rows('gfl')).toEqual(['antigravity · gemini-3.5-flash-lite'])
    // A first-word inner letter plus a later word initial also backtracks past Flash's `l`.
    expect(rows('dsl')).toEqual(['dsh · deepseek/deepseek-v4.1-flash-lite'])
    // Without a later word-start `l`, a mid-word `l` does not qualify.
    expect(rows('gfl')).not.toContain('antigravity · gemini-3.5-flash')
    expect(rows('dsl')).not.toContain('dsh · deepseek/deepseek-v4.1-flash')
  })

  it('retains an alternative direct candidate for typo splits', () => {
    const rows = (modelId: string, query: string) =>
      searchAgentPickerModels(
        [entry('dsh', 'DeepSeek Harness', [model(modelId, 'DeepSeek')])],
        query
      ).map(({ model: row }) => row.id)
    expect(rows('deepinfra/deepseek', 'deepdeepinfra')).toEqual(['deepinfra/deepseek'])
    expect(rows('deepinfra/deepseek', 'deepdeepinfa')).toEqual(['deepinfra/deepseek'])
    // The typo query must not depend on which word the direct half picks first.
    expect(rows('deepseek/deepinfra', 'deepdeepinfa')).toEqual(['deepseek/deepinfra'])
    // Mirror case: the right half is direct and the left half carries the typo.
    expect(rows('deepinfra/deepseek', 'deepinfadeep')).toEqual(['deepinfra/deepseek'])
    expect(rows('deepseek/deepinfra', 'deepinfadeep')).toEqual(['deepseek/deepinfra'])
  })

  it('keeps two-character agent prefix filtering', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', []),
      entry('codex', 'Codex', []),
      entry('cursor', 'Cursor', []),
      entry('gemini', 'Gemini', []),
      entry('antigravity', 'Antigravity', []),
      entry('opencode', 'OpenCode', [])
    ]
    const agents = (query: string) =>
      filterAgentPickerEntries(shared, query).map((row) => row.agent)
    // One or two letters only start a word, so "co" names Codex and not OpenCode.
    expect(agents('co')).toEqual(['codex'])
    expect(agents('op')).toEqual(['opencode'])
    expect(agents('ge')).toEqual(['gemini'])
    expect(agents('cu')).toEqual(['cursor'])
    expect(agents('an')).toEqual(['antigravity'])
  })

  it('resolves hyphenated exact agent ids before treating terms as literals', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [model('qwen3-max', 'Qwen3 Max')]),
      entry('qwen-code', 'Qwen Code', [
        model('qwen3-coder-plus', 'Qwen3 Coder Plus'),
        model('qwen-max', 'Qwen Max')
      ])
    ]
    const rows = (query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('qwen-code qwen3', 'claude')[0]).toBe('qwen-code · qwen3-coder-plus')
    expect(agentPickerQueryNamesOtherAgent(shared, 'qwen-code qwen3', 'claude')).toBe(true)
  })

  it('keeps exact agent matches ahead of active-pane substring matches', () => {
    const rows = (shared: AgentPickerEntry[], query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    // "code" names Codex by prefix; OpenCode matches the same letters mid-word.
    expect(
      rows(
        [
          entry('codex', 'Codex', [model('codex-model', 'Codex Model')]),
          entry('opencode', 'OpenCode', [model('opencode-model', 'OpenCode Model')])
        ],
        'code',
        'opencode'
      )
    ).toEqual(['codex · codex-model', 'opencode · opencode-model'])
    // Same-level substring matches keep the active pane first.
    expect(
      rows(
        [
          entry('opencode', 'OpenCode', [model('opencode-model', 'OpenCode Model')]),
          entry('opencode2', 'OpenCode 2', [model('opencode2-model', 'OpenCode 2 Model')])
        ],
        'code',
        'opencode2'
      )[0]
    ).toBe('opencode2 · opencode2-model')
  })

  it('lets an exactly named agent lead the active pane models and rows', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude-agent-teams', 'Claude Agent Teams', [model('claude-opus-5-5', 'Opus 5.5')]),
      entry('claude', 'Claude', [model('claude-sonnet-5-5', 'Sonnet 5.5')])
    ]
    const rows = (query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('claude', 'claude-agent-teams')).toEqual([
      'claude · claude-sonnet-5-5',
      'claude-agent-teams · claude-opus-5-5'
    ])
    expect(
      orderAgentPickerAgentRows(
        shared,
        filterAgentPickerEntries(shared, 'claude'),
        'claude',
        'claude-agent-teams'
      ).map((row) => row.agent)
    ).toEqual(['claude', 'claude-agent-teams'])
    // An alias match such as "ant" still keeps the active Ante tab ahead of Antigravity.
    const ant: AgentPickerEntry[] = [
      entry('antigravity', 'Antigravity', [model('gemini-4-neon', 'Gemini 4 Neon')]),
      entry('ante', 'Ante', [model('ante-1', 'Ante One')])
    ]
    expect(searchAgentPickerModels(ant, 'ant', undefined, 'ante')[0].entry.agent).toBe('ante')
  })

  it('keeps named-agent priority when literal-provider sorting moves legacy models last', () => {
    const shared: AgentPickerEntry[] = [
      entry('codex', 'Codex', [
        model('openai-codex/gpt-5.3-codex', 'GPT-5.3-Codex', { isLegacy: true })
      ]),
      entry('pi', 'Pi', [model('openai-codex/gpt-5.3-codex', 'GPT-5.3-Codex')])
    ]
    const rows = (query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    // Within the named group legacy rows still follow current ones, but the named group stays first.
    expect(rows('codex openai-codex/gpt-5.3-codex')).toEqual([
      'codex · openai-codex/gpt-5.3-codex',
      'pi · openai-codex/gpt-5.3-codex'
    ])
    expect(rows('codex openai-codex/gpt-5.3-codex', 'pi')).toEqual([
      'codex · openai-codex/gpt-5.3-codex',
      'pi · openai-codex/gpt-5.3-codex'
    ])
    // No named agent: current models stay ahead of legacy models across agents.
    expect(rows('openai-codex/gpt-5.3-codex')).toEqual([
      'pi · openai-codex/gpt-5.3-codex',
      'codex · openai-codex/gpt-5.3-codex'
    ])
  })

  it('orders agent rows with explicitly named agents ahead of the active pane', () => {
    const shared: AgentPickerEntry[] = [
      entry('copilot', 'GitHub Copilot', [model('copilot-model', 'Copilot Model')]),
      entry('pi', 'Pi', [model('pi-model', 'Pi Model')]),
      entry('codex', 'Codex', [model('codex-model', 'Codex Model')]),
      entry('opencode', 'OpenCode', [model('opencode-model', 'OpenCode Model')])
    ]
    const rows = (query: string, paneAgent: TuiAgent) =>
      orderAgentPickerAgentRows(
        shared,
        filterAgentPickerEntries(shared, query),
        query,
        paneAgent
      ).map((row) => row.agent)
    expect(rows('code', 'opencode')).toEqual(['codex', 'opencode'])
    expect(rows('co', 'copilot')).toEqual(['copilot', 'codex'])
  })

  it('keeps an explicit named agent ahead of another agent literal-id bonus', () => {
    const shared: AgentPickerEntry[] = [
      entry('pi', 'Pi', [model('openai-codex/gpt-5.3-codex', 'GPT-5.3-Codex')]),
      entry('codex', 'Codex', [
        model('openai-codex/gpt-5.3-codex-preview', 'GPT-5.3-Codex Preview')
      ])
    ]
    const rows = (query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('codex openai-codex/gpt-5.3-codex', 'pi')[0]).toBe(
      'codex · openai-codex/gpt-5.3-codex-preview'
    )
    expect(rows('openai-codex/gpt-5.3-codex', 'pi')[0]).toBe('pi · openai-codex/gpt-5.3-codex')
  })

  it('keeps literal provider/model ids and the active tab from being hijacked by aliases', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [
        model('claude-sonnet-4-6', 'Sonnet 4.6'),
        model('openrouter/deepseek-r1:free', 'DeepSeek R1')
      ]),
      entry('pi', 'Pi', [
        model('cc/claude-sonnet-4-6', 'Claude Sonnet 4.6'),
        model('openai-codex/gpt-5.3-codex', 'GPT-5.3-Codex')
      ]),
      entry('codex', 'Codex', [
        model('gpt-5.3-codex', 'GPT-5.3-Codex'),
        model('openai-codex/gpt-5.3-codex', 'GPT-5.3-Codex'),
        model('deepseek/deepseek-chat', 'DeepSeek Chat')
      ]),
      entry('antigravity', 'Antigravity', [model('gemini-4-neon', 'Gemini 4 Neon')]),
      entry('ante', 'Ante', [model('ante-1', 'Ante One')]),
      entry('dsh', 'DeepSeek Harness', [
        model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ])
    ]
    const rows = (query: string, paneAgent?: TuiAgent) =>
      searchAgentPickerModels(shared, query, undefined, paneAgent).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('cc/claude-sonnet-4-6', 'pi')[0]).toBe('pi · cc/claude-sonnet-4-6')
    expect(rows('cc/claude-sonnet-4-6', 'claude')[0]).toBe('pi · cc/claude-sonnet-4-6')
    expect(rows('gpt-5.3-codex', 'pi')[0]).toBe('pi · openai-codex/gpt-5.3-codex')
    const dsRows = rows('ds', 'claude')
    expect(dsRows[0]).toBe('claude · openrouter/deepseek-r1:free')
    expect(dsRows).toContain('dsh · deepseek/deepseek-v4.1-flash')
    expect(rows('codex ds')[0]).toBe('codex · deepseek/deepseek-chat')
    expect(rows('ant', 'ante')[0]).toBe('ante · ante-1')
    expect(filterAgentPickerEntries(shared, 'ds').map((row) => row.agent)).toEqual(['dsh'])
    expect(rows('codex openai-codex/gpt-5.3-codex', 'pi')[0]).toBe(
      'codex · openai-codex/gpt-5.3-codex'
    )
    expect(rows('openai-codex/gpt-5.3-codex', 'pi')[0]).toBe('pi · openai-codex/gpt-5.3-codex')
    expect(agentPickerQueryNamesOtherAgent(shared, 'cc hy amd', 'antigravity')).toBe(true)
    expect(agentPickerQueryNamesOtherAgent(shared, 'hy amd', 'antigravity')).toBe(false)
    expect(agentPickerQueryNamesOtherAgent(shared, 'claude sonnet', 'pi')).toBe(true)
  })

  it('matches versions, colons and alphanumeric boundaries', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [
        model('amd-token-factory/Hy4.1-flash', 'Hy4.1 Flash'),
        model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash')
      ]),
      entry('pi', 'Pi', [model('ollama/qwen2.5:7b', 'ollama/qwen2.5:7b')])
    ]
    const rows = (query: string) =>
      searchAgentPickerModels(shared, query).map(
        ({ entry: owner, model: row }) => `${owner.agent} · ${row.id}`
      )
    expect(rows('deepseek 4')[0]).toBe('claude · deepseek/deepseek-v4.1-flash')
    expect(rows('hy 4')[0]).toBe('claude · amd-token-factory/Hy4.1-flash')
    expect(rows('qwen 7b')).toEqual(['pi · ollama/qwen2.5:7b'])
    expect(rows('4.1')).toContain('claude · deepseek/deepseek-v4.1-flash')
  })

  it('skips hidden, running-only and unavailable models in fuzzy fallback', () => {
    const hidden = entry('claude', 'Claude', [
      model('opus', 'Opus', { hidden: true }),
      model('secret-running-only', 'Secret Running Only', { runningOnly: true })
    ])
    expect(searchAgentPickerModels([hidden], 'opsu')).toEqual([])
    expect(searchAgentPickerModels([hidden], 'secretrunning')).toEqual([])
    const pending: AgentPickerEntry = {
      ...entry('claude', 'Claude', [model('claude-sonnet-5-5', 'Sonnet 5.5')]),
      catalogRead: 'pending'
    }
    expect(searchAgentPickerModels([pending], 'sonet')).toEqual([])
    const unavailable: AgentPickerEntry = {
      ...entry('claude', 'Claude', [model('claude-sonnet-5-5', 'Sonnet 5.5')]),
      catalog: {
        origin: 'probe',
        fetchedAt: 1,
        models: [model('claude-sonnet-5-5', 'Sonnet 5.5')],
        unavailable: { reason: 'notSignedIn' }
      }
    }
    expect(searchAgentPickerModels([unavailable], 'sonet')).toEqual([])
    const chatUnavailable: AgentPickerEntry = {
      ...entry('claude', 'Claude', [model('claude-sonnet-5-5', 'Sonnet 5.5')]),
      rows: [{ kind: 'chat-unavailable', agent: 'claude', reason: 'too-old' }]
    }
    expect(searchAgentPickerModels([chatUnavailable], 'sonet')).toEqual([])
  })

  it('keeps effort matching in fuzzy fallback', () => {
    const shared: AgentPickerEntry[] = [
      entry('claude', 'Claude', [
        model('claude-sonnet-5-5', 'Sonnet 5.5', {
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'xhigh', label: 'Extra High' }
          ]
        })
      ])
    ]
    const found = searchAgentPickerModels(shared, 'sonet xhigh')
    expect(found).toHaveLength(1)
    expect(found[0].model.id).toBe('claude-sonnet-5-5')
    expect(found[0].choices.options?.effort).toBe('xhigh')
  })
})
