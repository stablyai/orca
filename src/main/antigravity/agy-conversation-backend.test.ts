import { expect, it } from 'vitest'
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
