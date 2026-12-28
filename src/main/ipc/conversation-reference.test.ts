import type { IpcHandleListener } from './lazy-ipc-handle-group'
import { describe, expect, it, vi } from 'vitest'
import { registerConversationReferenceHandlers } from './conversation-reference'

const mocks = vi.hoisted(() => ({
  listAiVaultSessions: vi.fn(),
  createLocalConversationReference: vi.fn(),
  readLocalConversationReference: vi.fn(),
  forwardConversationReference: vi.fn()
}))

vi.mock('../ai-vault/listing/cached-session-list', () => ({
  listAiVaultSessions: mocks.listAiVaultSessions
}))

vi.mock('../ai-vault/conversation-reference-reader', () => ({
  createLocalConversationReference: mocks.createLocalConversationReference,
  readLocalConversationReference: mocks.readLocalConversationReference
}))

vi.mock('../ai-vault/conversation-reference-routing', () => ({
  forwardConversationReference: mocks.forwardConversationReference
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Both conversation handlers ignore the Electron event.
const ipcEvent = {} as Parameters<IpcHandleListener>[0]

describe('conversation reference IPC handlers', () => {
  it('routes a paired source only to its own host and refuses SSH and mixed read-create payloads', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    registerConversationReferenceHandlers({
      handle: (channel, handler) => {
        handlers.set(channel, handler)
      }
    })
    const route = handlers.get('aiVault:routeConversationReference')!
    const request = {
      source: { kind: 'transcript', agent: 'claude', sessionId: 'same-id' },
      title: 'Paired conversation',
      executionHostId: 'runtime:source'
    }
    const reference = {
      uri: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=runtime%3Asource',
      title: request.title,
      agent: 'claude'
    }
    mocks.forwardConversationReference.mockResolvedValueOnce(reference)
    await expect(route(ipcEvent, request)).resolves.toEqual(reference)
    await expect(route(ipcEvent, { ...request, executionHostId: 'ssh:source' })).rejects.toThrow(
      'SSH host'
    )
    await expect(route(ipcEvent, { ...request, reference: reference.uri })).rejects.toThrow()
    expect(mocks.forwardConversationReference).toHaveBeenCalledExactlyOnceWith(
      'conversation.createReference',
      request
    )
    expect(mocks.createLocalConversationReference).not.toHaveBeenCalled()
    expect(mocks.readLocalConversationReference).not.toHaveBeenCalled()
  })

  it('includes Antigravity IDE sessions when validating local conversation references', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    registerConversationReferenceHandlers({
      handle: (channel, handler) => {
        handlers.set(channel, handler)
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

    const create = handlers.get('aiVault:routeConversationReference')
    expect(create).toBeDefined()
    await create!(ipcEvent, {
      source: { kind: 'transcript', agent: 'antigravity', sessionId: 'ag-ide-1' },
      title: 'Antigravity work',
      executionHostId: 'local'
    })

    expect(mocks.listAiVaultSessions).toHaveBeenCalledWith({
      unlimited: true,
      includeAntigravityIdeSessions: true
    })
  })

  it('enforces structured session access checks on IPC create and forwards them on IPC read', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    const ensureHost = vi.fn(async () => {})
    const assertAccess = vi.fn((sessionId: string) => {
      if (sessionId === 'bot-group-member-removed') {
        throw new Error('This bot is no longer a member of the group.')
      }
    })
    registerConversationReferenceHandlers(
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      },
      { ensureStructuredSessionOwnership: ensureHost, assertStructuredSessionAccess: assertAccess }
    )

    const create = handlers.get('aiVault:routeConversationReference')!
    await expect(
      create(ipcEvent, {
        source: {
          kind: 'structured',
          sessionId: 'bot-group-member-removed',
          workspaceId: 'ws-1'
        },
        title: 'Removed group member',
        executionHostId: 'local'
      })
    ).rejects.toThrow('This bot is no longer a member of the group.')
    expect(ensureHost).not.toHaveBeenCalled()

    const page = {
      reference: {
        uri: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local',
        title: 'Group chat',
        agent: 'claude'
      },
      messages: [],
      nextCursor: null,
      warnings: []
    }
    mocks.readLocalConversationReference.mockResolvedValueOnce(page)
    const read = handlers.get('aiVault:routeConversationReference')!
    await expect(
      read(ipcEvent, {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local'
      })
    ).resolves.toEqual(page)
    expect(mocks.readLocalConversationReference).toHaveBeenCalledWith(
      {
        reference: 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local'
      },
      undefined,
      ensureHost,
      assertAccess
    )
  })

  it('honors localOnly on IPC reads by returning local hits and rejecting local misses without forwarding', async () => {
    mocks.forwardConversationReference.mockReset()
    const handlers = new Map<string, IpcHandleListener>()
    registerConversationReferenceHandlers({
      handle: (channel, handler) => {
        handlers.set(channel, handler)
      }
    })
    const read = handlers.get('aiVault:routeConversationReference')!
    const uri =
      'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=runtime:env-1'
    const localPage = {
      reference: { uri, title: 'Local copy', agent: 'claude' },
      messages: [],
      nextCursor: null,
      warnings: []
    }

    mocks.readLocalConversationReference.mockResolvedValueOnce(localPage)
    await expect(read(ipcEvent, { reference: uri, localOnly: true })).resolves.toEqual(localPage)
    expect(mocks.forwardConversationReference).not.toHaveBeenCalled()

    mocks.readLocalConversationReference.mockResolvedValueOnce(null)
    await expect(read(ipcEvent, { reference: uri, localOnly: true })).rejects.toThrow(
      'The referenced conversation is unavailable on its source host.'
    )
    expect(mocks.forwardConversationReference).not.toHaveBeenCalled()

    const forwardedPage = {
      reference: { uri, title: 'Remote copy', agent: 'claude' },
      messages: [],
      nextCursor: null,
      warnings: []
    }
    mocks.readLocalConversationReference.mockResolvedValueOnce(null)
    mocks.forwardConversationReference.mockResolvedValueOnce(forwardedPage)
    await expect(read(ipcEvent, { reference: uri })).resolves.toEqual(forwardedPage)
    expect(mocks.forwardConversationReference).toHaveBeenCalledWith('conversation.read', {
      reference: uri
    })
  })
})
