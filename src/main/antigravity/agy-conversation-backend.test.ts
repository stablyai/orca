import { expect, it } from 'vitest'
import antigravityOptionsFixture from '../acp/fixtures/antigravity-v1.4.3-options.json'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { completeAcpHandshakeLink } from '../acp/options/acp-resume-cursor-sync'
import { AGY_CONVERSATION_BACKEND, readAgyConversationBackend } from './agy-conversation-backend'

it('records only the auth route and reported model', () => {
  const launch = {
    antigravityChatAuth: {
      method: 'agent-platform' as const,
      gcpProject: 'private-project-id',
      gcpLocation: 'private-location'
    },
    env: { GEMINI_API_KEY: 'private-api-key', AGY_TOKEN: 'private-token' },
    account: { email: 'private@example.test', id: 'private-account-id' }
  }
  const cursor = AGY_CONVERSATION_BACKEND.record(launch, {
    models: { currentModelId: 'gemini-4-carbon', availableModels: [] }
  })
  expect(cursor).toBe('{"v":1,"auth":"agent-platform","model":"gemini-4-carbon","mcp":[]}')
  expect(readAgyConversationBackend(cursor)).toEqual({
    v: 1,
    auth: 'agent-platform',
    model: 'gemini-4-carbon',
    mcp: []
  })
  expect(AGY_CONVERSATION_BACKEND.recordedModel?.(cursor)).toBe('gemini-4-carbon')
  expect(readAgyConversationBackend('{"v":1,"auth":"agy-login"}')).toEqual({
    v: 1,
    auth: 'agy-login'
  })
  expect(AGY_CONVERSATION_BACKEND.recordedModel?.('{"v":1,"auth":"agy-login"}')).toBeUndefined()
})

it.each([
  '{',
  '{"v":2,"auth":"agy-login"}',
  '{"v":1,"auth":"unknown-route"}',
  '{"v":1,"auth":"agy-login","model":false}',
  '{"v":1,"auth":"agy-login","email":"private@example.test"}',
  `${' '.repeat(4096)}{"v":1,"auth":"agy-login"}`
])('treats malformed, foreign or oversized cursors as unrecorded', (cursor) => {
  expect(readAgyConversationBackend(cursor)).toBeUndefined()
})

it('flags a recorded cursor model missing from availableModels even when currentModelId is offered', () => {
  const cursor = '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}'
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, {
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Neon High' }]
      }
    })
  ).toBe(true)
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-neon-high',
          options: [{ value: 'gemini-4-neon-high', name: 'Neon High' }]
        }
      ]
    })
  ).toBe(true)
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(cursor, {
      models: { currentModelId: 'gemini-4-carbon-medium', availableModels: [] }
    })
  ).toBe(false)
})

it('tracks MCP server name sets and triggers mcp-servers-changed when servers are removed, renamed, or pre-fix', () => {
  const srv = (name: string) => ({ name, command: 'node', args: [], env: [] })
  const response = { models: { currentModelId: 'gemini-4-carbon', availableModels: [] } }

  // Pre-fix cursor without `mcp` fails closed unless the non-bot host config is absent.
  // Truly cursorless adopted sessions only replace when bot-scoped; invalid/future cursors fail closed.
  const preFixCursor = '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}'
  expect(AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, {})).toBe(
    'mcp-servers-changed'
  )
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, {
      hostMcpConfigAbsent: true
    })
  ).toBeUndefined()
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, {
      hostMcpConfigAbsent: true,
      botScopedMcp: true
    })
  ).toBe('mcp-servers-changed')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, {
      hostMcpConfigAbsent: true,
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBe('mcp-servers-changed')
  expect(AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, {})).toBeUndefined()
  // Adopted external history sessions have no Orca servers attached yet; adding current ones is additive.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, {
      adopted: true,
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBeUndefined()
  // Non-adopted cursorless sessions still fail closed when MCP servers are present.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, {
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBe('mcp-servers-changed')
  // Present but malformed, oversized, or newer-schema cursors must never bypass rotation.
  for (const invalid of [
    '{',
    '{"v":2,"auth":"agy-login"}',
    `${' '.repeat(4096)}{"v":1,"auth":"agy-login"}`
  ]) {
    expect(
      AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(invalid, {
        hostMcpConfigAbsent: true,
        adopted: true
      })
    ).toBe('backend-changed')
  }
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, { botScopedMcp: true })
  ).toBe('mcp-servers-changed')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(preFixCursor, {
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBe('mcp-servers-changed')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, {
      botScopedMcp: true,
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBe('mcp-servers-changed')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, { botScopedMcp: true })
  ).toBe('mcp-servers-changed')

  // Recorded cursor allows resuming with the same set or a superset, and survives withModel().
  const recorded = AGY_CONVERSATION_BACKEND.record(
    { botScopedMcp: true, mcpServers: [srv('correspondence_11111111')] },
    response
  )
  const parsed = readAgyConversationBackend(recorded)
  expect(Array.isArray(parsed?.mcp) && parsed.mcp).toHaveLength(1)
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      botScopedMcp: true,
      mcpServers: [srv('correspondence_11111111')]
    })
  ).toBeUndefined()
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      botScopedMcp: true,
      mcpServers: [srv('correspondence_11111111'), srv('hindsight_22222222')]
    })
  ).toBeUndefined()

  const withNewModel = AGY_CONVERSATION_BACKEND.withModel?.(recorded, 'gemini-4-neon-high')
  expect(readAgyConversationBackend(withNewModel)?.mcp).toEqual(parsed?.mcp)

  // Renaming or removing a recorded server forces a clean replacement (never 'backend-changed').
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      botScopedMcp: true,
      mcpServers: [srv('correspondence_99999999')]
    })
  ).toBe('mcp-servers-changed')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      botScopedMcp: true,
      mcpServers: []
    })
  ).toBe('mcp-servers-changed')

  // Auth route change still takes precedence as 'backend-changed'.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      antigravityChatAuth: { method: 'gemini-api-key' },
      botScopedMcp: true,
      mcpServers: []
    })
  ).toBe('backend-changed')

  // Over 200 MCP servers collapses to a bounded digest strictly under MAX_CURSOR_LENGTH.
  const manyServers = Array.from({ length: 220 }, (_, i) => srv(`tool_${i}`))
  const manyCursor = AGY_CONVERSATION_BACKEND.record(
    { botScopedMcp: true, mcpServers: manyServers },
    response
  )
  expect(manyCursor!.length).toBeLessThan(256)
  expect(typeof readAgyConversationBackend(manyCursor)?.mcp).toBe('string')
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(manyCursor, {
      botScopedMcp: true,
      mcpServers: manyServers
    })
  ).toBeUndefined()
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(manyCursor, {
      botScopedMcp: true,
      mcpServers: manyServers.slice(1)
    })
  ).toBe('mcp-servers-changed')
})

it('hashes only Orca-delivered servers when orcaMcpServerNames excludes forwarded own servers', () => {
  const httpServer = (name: string) => ({
    type: 'http' as const,
    name,
    url: `https://${name}.example.com/mcp`,
    headers: []
  })
  const orcaServer = { name: 'correspondence_11111111', command: 'node', args: [], env: [] }
  const response = { models: { currentModelId: 'gemini-4-carbon', availableModels: [] } }

  // Adopted cursorless chats with only forwarded own servers must not be replaced.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(undefined, {
      mcpServers: [httpServer('figma')],
      orcaMcpServerNames: []
    })
  ).toBeUndefined()

  // Recording with a forwarded own server alongside an Orca server hashes only Orca's.
  const recorded = AGY_CONVERSATION_BACKEND.record(
    {
      mcpServers: [orcaServer, httpServer('figma')],
      orcaMcpServerNames: [orcaServer.name]
    },
    response
  )
  expect(readAgyConversationBackend(recorded)?.mcp).toHaveLength(1)

  // Removing or renaming the user's own forwarded server never triggers replacement.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      mcpServers: [orcaServer],
      orcaMcpServerNames: [orcaServer.name]
    })
  ).toBeUndefined()

  // Removing Orca's server still triggers replacement even if own servers remain.
  expect(
    AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(recorded, {
      mcpServers: [httpServer('figma')],
      orcaMcpServerNames: []
    })
  ).toBe('mcp-servers-changed')
})

it('never writes a placeholder enum or blank model into the cursor on a cold open or withModel', () => {
  const saved = '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}'
  const availableModels = [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]

  for (const bad of ['MODEL_PLACEHOLDER_M533', '  MODEL_PLACEHOLDER_M533  ', '', '   ']) {
    const preserved = AGY_CONVERSATION_BACKEND.record(
      {},
      { models: { currentModelId: bad, availableModels } },
      saved
    )
    expect(readAgyConversationBackend(preserved)?.model).toBe('gemini-4-neon-high')

    const fresh = AGY_CONVERSATION_BACKEND.record(
      {},
      { models: { currentModelId: bad, availableModels } }
    )
    expect(readAgyConversationBackend(fresh)?.model).toBeUndefined()

    const fromSelect = AGY_CONVERSATION_BACKEND.record(
      {},
      {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            name: 'Model',
            type: 'select',
            currentValue: bad,
            options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }]
          }
        ]
      },
      saved
    )
    expect(readAgyConversationBackend(fromSelect)?.model).toBe('gemini-4-neon-high')

    expect(AGY_CONVERSATION_BACKEND.withModel?.(saved, bad)).toBeUndefined()
  }
})

it('recognizes id-only model configOptions without category for record, movedAfterResume, and offeredResumeModel', () => {
  const response = {
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }]
      }
    ]
  }
  const recorded = AGY_CONVERSATION_BACKEND.record({}, response)
  expect(readAgyConversationBackend(recorded)?.model).toBe('gemini-4-neon')

  const activeCursor = '{"v":1,"auth":"agy-login","model":"gemini-4-neon","mcp":[]}'
  const retiredCursor = '{"v":1,"auth":"agy-login","model":"gemini-4-retired","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(retiredCursor, response)).toBe(true)
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(activeCursor, response)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(activeCursor, response)).toBe(
    'gemini-4-neon'
  )
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(retiredCursor, response)).toBeUndefined()
})

const makeDualCfg = (
  modelCurrent: string,
  modelOpts: [string, string][],
  effortCurrent: string,
  effortOpts: string[]
) => [
  {
    id: 'model',
    category: 'model' as const,
    name: 'Model',
    type: 'select' as const,
    currentValue: modelCurrent,
    options: modelOpts.map(([value, name]) => ({ value, name }))
  },
  {
    id: 'thought_level',
    category: 'thought_level' as const,
    name: 'Thought Level',
    type: 'select' as const,
    currentValue: effortCurrent,
    options: effortOpts.map((value) => ({ value, name: value }))
  }
]
const makeDualModels = (currentModelId: string, rows: [string, string][]) => ({
  currentModelId,
  availableModels: rows.map(([modelId, name]) => ({ modelId, name }))
})

it('treats configOptions as authoritative over diverging legacy models while preserving anchored Antigravity variants', () => {
  const addedInConfig = {
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
    },
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'magpie/copilot/claude-opus-4-6:high',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'magpie/copilot/claude-opus-4-6:high', name: 'Opus High' }
        ]
      }
    ]
  }
  const addedCursor =
    '{"v":1,"auth":"agy-login","model":"magpie/copilot/claude-opus-4-6:high","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(addedCursor, addedInConfig)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(addedCursor, addedInConfig)).toBe(
    'magpie/copilot/claude-opus-4-6:high'
  )
  expect(
    readAgyConversationBackend(AGY_CONVERSATION_BACKEND.record({}, addedInConfig))?.model
  ).toBe('magpie/copilot/claude-opus-4-6:high')

  const removedFromConfig = {
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' }
      ]
    },
    configOptions: [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }]
      }
    ]
  }
  const staleCursor = '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(staleCursor, removedFromConfig)).toBe(true)
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(staleCursor, removedFromConfig)
  ).toBeUndefined()

  const hyphenatedDualField = {
    models: makeDualModels('gemini-3-flash-low', [
      ['gemini-3-flash-low', 'Gemini 3 Flash (Low)'],
      ['gemini-3-flash-high', 'Gemini 3 Flash (High)']
    ]),
    configOptions: makeDualCfg(
      'gemini-3-flash',
      [
        ['gemini-3.1-pro', 'Gemini 3.1 Pro'],
        ['gemini-3-flash', 'Gemini 3 Flash']
      ],
      'low',
      ['low', 'high']
    )
  }
  const hyphenCursor = '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(hyphenCursor, hyphenatedDualField)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(hyphenCursor, hyphenatedDualField)).toBe(
    'gemini-3-flash-low'
  )
  expect(
    readAgyConversationBackend(AGY_CONVERSATION_BACKEND.record({}, hyphenatedDualField))?.model
  ).toBe('gemini-3-flash-low')

  const groupedDualField = {
    models: makeDualModels('copilot/gemini-4-neon:low', [
      ['copilot/gemini-4-neon:low', 'Gemini 4 Neon · Copilot (Low)'],
      ['copilot/gemini-4-neon:high', 'Gemini 4 Neon · Copilot (High)']
    ]),
    configOptions: makeDualCfg(
      'gemini-4-neon-·-copilot',
      [['gemini-4-neon-·-copilot', 'Gemini 4 Neon · Copilot']],
      'low',
      ['low', 'high']
    )
  }
  const groupedCursor = '{"v":1,"auth":"agy-login","model":"copilot/gemini-4-neon:low","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(groupedCursor, groupedDualField)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(groupedCursor, groupedDualField)).toBe(
    'copilot/gemini-4-neon:low'
  )
  expect(
    readAgyConversationBackend(AGY_CONVERSATION_BACKEND.record({}, groupedDualField))?.model
  ).toBe('copilot/gemini-4-neon:low')

  const placeholderInConfig = {
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
    },
    configOptions: [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: 'MODEL_PLACEHOLDER_M533',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }]
      }
    ]
  }
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      placeholderInConfig
    )
  ).toBe(true)
  expect(
    readAgyConversationBackend(AGY_CONVERSATION_BACKEND.record({}, placeholderInConfig))?.model
  ).toBeUndefined()

  const emptyConfigSelect = {
    models: {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
    },
    configOptions: [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: '',
        options: []
      }
    ]
  }
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      emptyConfigSelect
    )
  ).toBe(false)
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      emptyConfigSelect
    )
  ).toBeUndefined()
})

it('preserves grouped gateway selectors with non-standard sibling levels, single colon variants, and custom live effort levels', () => {
  const groupedWithExtraHigh = {
    models: makeDualModels('copilot/vega:low', [
      ['copilot/vega:low', 'Vega · Copilot (Low)'],
      ['copilot/vega:high', 'Vega · Copilot (High)'],
      ['copilot/vega:extra-high', 'Vega · Copilot (Extra High)']
    ]),
    configOptions: makeDualCfg('vega-·-copilot', [['vega-·-copilot', 'Vega · Copilot']], 'low', [
      'low',
      'high',
      'extra-high'
    ])
  }
  const vegaRecorded = AGY_CONVERSATION_BACKEND.record({}, groupedWithExtraHigh)
  expect(readAgyConversationBackend(vegaRecorded)?.model).toBe('copilot/vega:low')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(vegaRecorded, groupedWithExtraHigh)).toBe(
    false
  )
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(vegaRecorded, groupedWithExtraHigh)).toBe(
    'copilot/vega:low'
  )
  const vegaExtraHighCursor =
    '{"v":1,"auth":"agy-login","model":"copilot/vega:extra-high","mcp":[]}'
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(vegaExtraHighCursor, groupedWithExtraHigh)
  ).toBe(false)
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(vegaExtraHighCursor, groupedWithExtraHigh)
  ).toBe('copilot/vega:extra-high')

  const singleColonVariant = {
    models: makeDualModels('copilot/custom:high', [
      ['copilot/custom', 'Custom'],
      ['copilot/custom:high', 'Custom (High)']
    ]),
    configOptions: makeDualCfg('copilot/custom', [['copilot/custom', 'Custom']], 'high', ['high'])
  }
  const singleColonRecorded = AGY_CONVERSATION_BACKEND.record({}, singleColonVariant)
  expect(readAgyConversationBackend(singleColonRecorded)?.model).toBe('copilot/custom:high')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(singleColonRecorded, singleColonVariant)).toBe(
    false
  )
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(singleColonRecorded, singleColonVariant)
  ).toBe('copilot/custom:high')

  const customLiveEffort = {
    models: makeDualModels('gemini-4-neon-turbo', [
      ['gemini-4-neon-turbo', 'Gemini 4 Neon (Turbo)'],
      ['gemini-4-neon-high', 'Gemini 4 Neon (High)']
    ]),
    configOptions: makeDualCfg('gemini-4-neon', [['gemini-4-neon', 'Gemini 4 Neon']], 'turbo', [
      'turbo',
      'high'
    ])
  }
  const customEffortRecorded = AGY_CONVERSATION_BACKEND.record({}, customLiveEffort)
  expect(readAgyConversationBackend(customEffortRecorded)?.model).toBe('gemini-4-neon-turbo')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(customEffortRecorded, customLiveEffort)).toBe(
    false
  )
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(customEffortRecorded, customLiveEffort)
  ).toBe('gemini-4-neon-turbo')
})

it('preserves active bare family, grouped alias, overlapping prefix, and colon-effort cursors across config-only to dual-field handshakes', async () => {
  const resumeHandshake = async (
    cursor: string | undefined,
    response: Parameters<typeof completeAcpHandshakeLink>[1]['response']
  ) => {
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(response)
    const writes: string[] = []
    const connection = {
      kept: null,
      exited: false,
      closed: false,
      setConfigOption: async (id: string, value: string) => {
        writes.push(`${id}=${value}`)
        return { configOptions: response.configOptions }
      },
      setModel: async () => ({})
    }
    const result = await completeAcpHandshakeLink(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these launch fields.
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          cwd: '/tmp',
          env: {},
          resume: { sessionId: 'native-family', key: 'k', cursor, lossKeys: [] }
        } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['launch'],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these connection members.
        connection: connection as unknown as Parameters<
          typeof completeAcpHandshakeLink
        >[0]['connection'],
        options,
        acquire: { fence: 2 },
        deps: {},
        signal: new AbortController().signal
      },
      { kind: 'resume', sessionId: 'native-family', response },
      null
    )
    return { result, writes }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recorded agy v1.4.3 fixture matches ACP session response shape.
  const dualField = antigravityOptionsFixture.session as unknown as Parameters<
    typeof AGY_CONVERSATION_BACKEND.record
  >[1]
  const bareCursor = AGY_CONVERSATION_BACKEND.record({}, { configOptions: dualField.configOptions })
  expect(bareCursor).toBe('{"v":1,"auth":"agy-login","model":"gemini-3.8-flash","mcp":[]}')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareCursor, dualField)).toBe(false)
  const resumed = await resumeHandshake(bareCursor, dualField)
  expect(resumed.writes).toEqual([])
  expect(resumed.result.resumeCursor).toBe(
    '{"v":1,"auth":"agy-login","model":"gemini-3.8-flash-high","mcp":[]}'
  )
  const driftedDualField = {
    ...dualField,
    configOptions: dualField.configOptions?.map((opt) =>
      opt.id === 'model' && opt.type === 'select' ? { ...opt, currentValue: 'gemini-3.1-pro' } : opt
    )
  }
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareCursor, driftedDualField)).toBe(true)
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(bareCursor, driftedDualField)
  ).toBeUndefined()

  const makeCfg = makeDualCfg
  const makeModels = makeDualModels

  const groupedConfig = makeCfg(
    'gemini-4-neon-·-copilot',
    [['gemini-4-neon-·-copilot', 'Gemini 4 Neon · Copilot']],
    'low',
    ['low']
  )
  const aliasCursor = AGY_CONVERSATION_BACKEND.record({}, { configOptions: groupedConfig })
  const groupedDual = {
    models: makeModels('copilot/gemini-4-neon:low', [
      ['copilot/gemini-4-neon:low', 'Gemini 4 Neon · Copilot (Low)']
    ]),
    configOptions: groupedConfig
  }
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(aliasCursor, groupedDual)).toBe(false)
  const aliasResumed = await resumeHandshake(aliasCursor, groupedDual)
  expect(aliasResumed.writes).toEqual([])
  expect(aliasResumed.result.resumeCursor).toBe(
    '{"v":1,"auth":"agy-login","model":"copilot/gemini-4-neon:low","mcp":[]}'
  )

  const overlapConfig = makeCfg(
    'foo-extra',
    [
      ['foo', 'Foo'],
      ['foo-extra', 'Foo Extra']
    ],
    'high',
    ['high', 'extra-high']
  )
  const overlapCursor = AGY_CONVERSATION_BACKEND.record({}, { configOptions: overlapConfig })
  const overlapDual = {
    models: makeModels('foo-extra-high', [['foo-extra-high', 'Foo Extra High']]),
    configOptions: overlapConfig
  }
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(overlapCursor, overlapDual)).toBe(false)
  const overlapResumed = await resumeHandshake(overlapCursor, overlapDual)
  expect(overlapResumed.writes).toEqual([])
  expect(overlapResumed.result.resumeCursor).toBe(
    '{"v":1,"auth":"agy-login","model":"foo-extra-high","mcp":[]}'
  )
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(overlapCursor, {
      ...overlapDual,
      configOptions: overlapConfig.map((opt) =>
        opt.id === 'model' ? { ...opt, currentValue: 'foo' } : opt
      )
    })
  ).toBe(true)

  const colonEffortDual = {
    models: makeModels('foo:custom:high', [['foo:custom:high', 'Foo Custom High']]),
    configOptions: makeCfg('foo', [['foo', 'Foo']], 'custom:high', ['custom:high'])
  }
  const colonCursor = AGY_CONVERSATION_BACKEND.record({}, colonEffortDual)
  expect(colonCursor).toBe('{"v":1,"auth":"agy-login","model":"foo:custom:high","mcp":[]}')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(colonCursor, colonEffortDual)).toBe(false)
  const colonResumed = await resumeHandshake(colonCursor, colonEffortDual)
  expect(colonResumed.writes).toEqual([])
  expect(colonResumed.result.resumeCursor).toBe(colonCursor)

  const leadingDelimDual = {
    models: makeModels(':foo:high', [[':foo:high', 'Leading Colon']]),
    configOptions: makeCfg(':foo', [[':foo', 'Leading Colon']], 'high', ['high'])
  }
  const leadingCursor = AGY_CONVERSATION_BACKEND.record({}, leadingDelimDual)
  expect(leadingCursor).toBe('{"v":1,"auth":"agy-login","model":":foo:high","mcp":[]}')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(leadingCursor, leadingDelimDual)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(leadingCursor, leadingDelimDual)).toBe(
    ':foo:high'
  )

  const twinDual = {
    models: makeModels('foo-high', [
      ['foo-high', 'Foo High'],
      ['foo:high', 'Foo Colon High']
    ]),
    configOptions: makeCfg('foo', [['foo', 'Foo']], 'high', ['high'])
  }
  const hyphenTwinCursor = '{"v":1,"auth":"agy-login","model":"foo-high","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(hyphenTwinCursor, twinDual)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(hyphenTwinCursor, twinDual)).toBe('foo-high')

  const missingConcreteRow = {
    models: makeModels('foo-high', [['foo-high', 'Foo High']]),
    configOptions: makeCfg('foo', [['foo', 'Foo']], 'turbo', ['turbo'])
  }
  const bareFooCursor = '{"v":1,"auth":"agy-login","model":"foo","mcp":[]}'
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareFooCursor, missingConcreteRow)).toBe(true)
  expect(
    AGY_CONVERSATION_BACKEND.offeredResumeModel?.(bareFooCursor, missingConcreteRow)
  ).toBeUndefined()

  const conflictingLevel = {
    models: makeModels('foo:low', [['foo:low', 'Foo (Low)']]),
    configOptions: makeCfg(
      'foo:low',
      [
        ['foo:low', 'Foo (Low)'],
        ['foo:high', 'Foo (High)']
      ],
      'high',
      ['low', 'high']
    )
  }
  expect(AGY_CONVERSATION_BACKEND.record({}, conflictingLevel)).toBe(
    '{"v":1,"auth":"agy-login","mcp":[]}'
  )
  const standaloneColon = {
    models: makeModels('foo:low', [['foo:low', 'Foo (Low)']]),
    configOptions: makeCfg('foo:low', [['foo:low', 'Foo (Low)']], 'high', ['low', 'high'])
  }
  expect(AGY_CONVERSATION_BACKEND.record({}, standaloneColon)).toBe(
    '{"v":1,"auth":"agy-login","model":"foo:low","mcp":[]}'
  )

  const gatewayBaseDual = {
    models: makeModels('foo', [
      ['foo', 'Foo'],
      ['foo:low', 'Foo (Low)']
    ]),
    configOptions: makeCfg(
      'foo',
      [
        ['foo', 'Foo'],
        ['foo:low', 'Foo (Low)']
      ],
      'high',
      ['low', 'high']
    )
  }
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareFooCursor, gatewayBaseDual)).toBe(false)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(bareFooCursor, gatewayBaseDual)).toBe('foo')

  const concreteColonEffort = {
    models: makeModels('foo:custom:high', [
      ['foo:custom:low', 'Foo (Custom Low)'],
      ['foo:custom:high', 'Foo (Custom High)']
    ]),
    configOptions: makeCfg(
      'foo:custom:high',
      [
        ['foo', 'Foo'],
        ['foo:custom:low', 'Foo (Custom Low)'],
        ['foo:custom:high', 'Foo (Custom High)']
      ],
      'custom:high',
      ['custom:low', 'custom:high']
    )
  }
  const concreteColonCursor = AGY_CONVERSATION_BACKEND.record({}, concreteColonEffort)
  expect(concreteColonCursor).toBe('{"v":1,"auth":"agy-login","model":"foo:custom:high","mcp":[]}')
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(concreteColonCursor, concreteColonEffort)
  ).toBe(false)

  const matchingOverlap = {
    models: makeModels('foo:high:high', [['foo:high:high', 'Foo High High']]),
    configOptions: makeCfg(
      'foo:high',
      [
        ['foo:low', 'Foo Low'],
        ['foo:high', 'Foo High']
      ],
      'high',
      ['low', 'high']
    )
  }
  const overlapMatchedCursor = AGY_CONVERSATION_BACKEND.record({}, matchingOverlap)
  expect(overlapMatchedCursor).toBe('{"v":1,"auth":"agy-login","model":"foo:high:high","mcp":[]}')
  expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(overlapMatchedCursor, matchingOverlap)).toBe(
    false
  )
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(overlapMatchedCursor, matchingOverlap)).toBe(
    'foo:high:high'
  )

  const bareSingleColonDual = {
    models: makeModels('copilot/custom:high', [
      ['copilot/custom', 'Custom'],
      ['copilot/custom:high', 'Custom (High)']
    ]),
    configOptions: makeCfg('copilot/custom', [['copilot/custom', 'Custom']], 'high', ['high'])
  }
  const bareSingleColonCursor = '{"v":1,"auth":"agy-login","model":"copilot/custom","mcp":[]}'
  expect(
    AGY_CONVERSATION_BACKEND.movedAfterResume?.(bareSingleColonCursor, bareSingleColonDual)
  ).toBe(false)
  const bareSingleResumed = await resumeHandshake(bareSingleColonCursor, bareSingleColonDual)
  expect(bareSingleResumed.writes).toEqual([])
  expect(bareSingleResumed.result.resumeCursor).toBe(
    '{"v":1,"auth":"agy-login","model":"copilot/custom:high","mcp":[]}'
  )

  const fooHighCursor = '{"v":1,"auth":"agy-login","model":"foo:high","mcp":[]}'
  const models = makeModels('foo:high', [
    ['foo:high:high', 'Foo High High'],
    ['foo:high', 'Foo High']
  ])
  const singleChoice = makeCfg('foo:high', [['foo:high', 'Foo High']], 'high', ['high'])
  for (const configOptions of [singleChoice, matchingOverlap.configOptions]) {
    const response = { configOptions, models }
    expect(AGY_CONVERSATION_BACKEND.record({}, response)).toBe(fooHighCursor)
    expect(AGY_CONVERSATION_BACKEND.movedAfterResume?.(fooHighCursor, response)).toBe(false)
    const resumed = await resumeHandshake(fooHighCursor, response)
    expect(resumed.writes).toEqual([])
    expect(resumed.result.resumeCursor).toBe(fooHighCursor)
  }
  const { configOptions } = matchingOverlap
  const configCursor = AGY_CONVERSATION_BACKEND.record({}, { configOptions })
  expect(configCursor).toBe(fooHighCursor)
  expect(AGY_CONVERSATION_BACKEND.offeredResumeModel?.(configCursor, matchingOverlap)).toBe(
    'foo:high:high'
  )
  const expandedResume = await resumeHandshake(configCursor, matchingOverlap)
  expect(expandedResume.writes).toEqual([])
  expect(expandedResume.result.resumeCursor).toBe(overlapMatchedCursor)
})
