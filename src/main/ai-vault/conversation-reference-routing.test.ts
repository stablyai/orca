import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeEnvironmentRevisionFailure } from '../runtime/environments/requests/runtime-environment-revision-guard'
import { forwardConversationReference } from './conversation-reference-routing'
import { conversationReferenceUri } from '#shared/conversation-reference'

const remote = vi.hoisted(() => ({ call: vi.fn(), findRelayable: vi.fn() }))
vi.mock('../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: remote.call
}))
vi.mock('../runtime/environments/mobile-relay/relayable-runtime-environments', () => ({
  findRelayableEnvironment: remote.findRelayable
}))

const reference = conversationReferenceUri(
  '12345678-1234-4234-8234-123456789abc',
  'runtime:source-host'
)

beforeEach(() => {
  remote.call.mockReset()
  remote.findRelayable.mockReset()
})

describe('remote conversation references', () => {
  it('reports old hosts instead of silently reading a broader source', async () => {
    remote.call.mockResolvedValue({
      ok: false,
      error: { code: 'method_not_found', message: 'unknown' }
    })
    await expect(forwardConversationReference('conversation.read', { reference })).rejects.toThrow(
      'Update the source Orca host'
    )
    expect(remote.call.mock.calls.at(-1)?.[3]).toEqual({ reference, localOnly: true })
  })

  it('checks the remote page shape before giving it to the viewer or agent', async () => {
    remote.call.mockResolvedValue({ ok: true, result: { messages: 'invalid result' } })
    await expect(forwardConversationReference('conversation.read', { reference })).rejects.toThrow()
    remote.call.mockResolvedValue({
      ok: true,
      result: {
        reference: { uri: reference, title: 'Source', agent: 'codex' },
        messages: [],
        nextCursor: null,
        warnings: []
      }
    })
    await expect(
      forwardConversationReference('conversation.read', { reference })
    ).resolves.toMatchObject({ reference: { uri: reference }, messages: [] })
  })

  it('does not treat another host local path as a local source', async () => {
    await expect(
      forwardConversationReference('conversation.read', {
        reference: conversationReferenceUri('12345678-1234-4234-8234-123456789abc')
      })
    ).rejects.toThrow('not available on this host')
  })

  it('rejects a valid page and a created link for a different host', async () => {
    const other = {
      uri: conversationReferenceUri('12345678-1234-4234-8234-123456789abc'),
      title: 'Other',
      agent: 'claude'
    }
    remote.call.mockResolvedValueOnce({
      ok: true,
      result: { reference: other, messages: [], nextCursor: null, warnings: [] }
    })
    await expect(forwardConversationReference('conversation.read', { reference })).rejects.toThrow(
      'source conversation changed'
    )
    remote.call.mockResolvedValueOnce({ ok: true, result: other })
    await expect(
      forwardConversationReference('conversation.createReference', {
        source: { kind: 'structured', workspaceId: 'project', sessionId: 'chat' },
        title: 'Project',
        executionHostId: 'runtime:source-host'
      })
    ).rejects.toThrow('source host changed')
  })

  it('keeps a legacy WSL reference bound to the pairing admitted before dispatch', async () => {
    remote.findRelayable.mockResolvedValue({
      environment: { id: 'source-host', createdAt: 41 },
      reach: 'ready'
    })
    remote.call.mockImplementation(async (_path, _id, _method, _params, _timeout, revision) => {
      const failure = runtimeEnvironmentRevisionFailure(
        {
          id: 'source-host',
          name: 'New pairing',
          createdAt: 42,
          updatedAt: 42,
          lastUsedAt: null,
          runtimeId: 'replacement',
          endpoints: [],
          preferredEndpointId: 'test'
        },
        revision,
        'conversation.read'
      )
      return (
        failure ?? {
          ok: true,
          result: {
            reference: { uri: reference, title: 'New pairing', agent: 'claude' },
            messages: [],
            nextCursor: null,
            warnings: []
          }
        }
      )
    })
    await expect(
      forwardConversationReference('conversation.read', { reference }, { ownWslHostsOnly: true })
    ).rejects.toThrow(/changed/i)
  })

  it('refuses unrelated paired servers for ownWslHostsOnly callers and allows own WSL hosts', async () => {
    remote.findRelayable.mockResolvedValue({ environment: { id: 'source-host' }, reach: null })
    await expect(
      forwardConversationReference('conversation.read', { reference }, { ownWslHostsOnly: true })
    ).rejects.toThrow('not available on this host')
    expect(remote.call).not.toHaveBeenCalled()

    remote.findRelayable.mockResolvedValue({
      environment: { id: 'source-host', pairingRevision: 42 },
      reach: 'ready'
    })
    remote.call.mockResolvedValue({
      ok: true,
      result: {
        reference: { uri: reference, title: 'WSL source', agent: 'claude' },
        messages: [],
        nextCursor: null,
        warnings: []
      }
    })
    await expect(
      forwardConversationReference('conversation.read', { reference }, { ownWslHostsOnly: true })
    ).resolves.toMatchObject({ reference: { uri: reference }, messages: [] })
    expect(remote.call).toHaveBeenCalledWith(
      expect.any(String),
      'source-host',
      'conversation.read',
      { reference, localOnly: true },
      60_000,
      42,
      undefined,
      { background: true, preparation: { wslStart: 'never', background: true } }
    )
  })
})
