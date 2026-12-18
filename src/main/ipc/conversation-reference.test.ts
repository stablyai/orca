import { describe, expect, it, vi } from 'vitest'
import { registerConversationReferenceHandlers } from './conversation-reference'

const mocks = vi.hoisted(() => ({
  listAiVaultSessions: vi.fn(),
  createLocalConversationReference: vi.fn()
}))

vi.mock('../ai-vault/listing/cached-session-list', () => ({
  listAiVaultSessions: mocks.listAiVaultSessions
}))

vi.mock('../ai-vault/conversation-reference-reader', () => ({
  createLocalConversationReference: mocks.createLocalConversationReference,
  readLocalConversationReference: vi.fn()
}))

describe('conversation reference IPC handlers', () => {
  it('includes Antigravity IDE sessions when validating local conversation references', async () => {
    const handlers = new Map<string, (event: unknown, input: unknown) => Promise<unknown>>()
    registerConversationReferenceHandlers({
      handle: (channel, handler) => {
        handlers.set(channel, handler as (event: unknown, input: unknown) => Promise<unknown>)
      }
    })
    mocks.listAiVaultSessions.mockResolvedValue({
      sessions: [],
      issues: [],
      scannedAt: new Date(0).toISOString()
    })
    mocks.createLocalConversationReference.mockImplementation(
      async (_request: unknown, list: () => Promise<unknown>) => {
        await list()
        return {
          uri: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local',
          title: 'Antigravity work',
          agent: 'antigravity'
        }
      }
    )

    const create = handlers.get('conversation:createReference')
    expect(create).toBeDefined()
    await create!(null, {
      source: { kind: 'transcript', agent: 'antigravity', sessionId: 'ag-ide-1' },
      title: 'Antigravity work',
      executionHostId: 'local'
    })

    expect(mocks.listAiVaultSessions).toHaveBeenCalledWith({
      unlimited: true,
      includeAntigravityIdeSessions: true
    })
  })
})
