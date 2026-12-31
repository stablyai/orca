import { describe, expect, it, vi } from 'vitest'
import { forwardConversationReference } from './conversation-reference-routing'
import { conversationReferenceUri } from '#shared/conversation-reference'

const remote = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: remote.call
}))
vi.mock('../runtime/environments/mobile-relay/relayable-runtime-environments', () => ({
  findRelayableEnvironment: vi.fn(async () => ({
    reach: {},
    environment: { pairingRevision: 1 }
  }))
}))

const reference = conversationReferenceUri(
  '12345678-1234-4234-8234-123456789abc',
  'runtime:source-host'
)

describe('remote conversation references', () => {
  it('refuses an old host silently pinning a new reference but can still read the old link', async () => {
    const pinned = { uri: `${reference}&at=2`, title: 'Source', agent: 'codex' }
    remote.call.mockResolvedValueOnce({ ok: true, result: pinned })
    await expect(
      forwardConversationReference('conversation.createReference', {
        source: { kind: 'structured', sessionId: 'source', workspaceId: 'workspace' },
        executionHostId: 'runtime:source-host',
        title: 'Source'
      })
    ).rejects.toThrow('Update the source Orca host')
    remote.call.mockResolvedValueOnce({
      ok: true,
      result: { reference: pinned, messages: [], warnings: [], nextCursor: null }
    })
    await expect(
      forwardConversationReference('conversation.read', { reference: pinned.uri })
    ).resolves.toMatchObject({ reference: pinned })
  })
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

  it('rejects a well-formed page belonging to a different source with the same title', async () => {
    remote.call.mockResolvedValue({
      ok: true,
      result: {
        reference: {
          uri: conversationReferenceUri(
            '22345678-1234-4234-8234-123456789abc',
            'runtime:source-host'
          ),
          title: 'Source',
          agent: 'codex'
        },
        messages: [],
        nextCursor: null,
        warnings: []
      }
    })
    await expect(forwardConversationReference('conversation.read', { reference })).rejects.toThrow(
      'source conversation changed'
    )
  })

  it('does not treat another host local path as a local source', async () => {
    await expect(
      forwardConversationReference('conversation.read', {
        reference: conversationReferenceUri('12345678-1234-4234-8234-123456789abc')
      })
    ).rejects.toThrow('not available on this host')
  })

  it('forwards WSL-only and cancellation controls to the target runtime for reads and creates', async () => {
    const controller = new AbortController()
    remote.call.mockResolvedValue({
      ok: true,
      result: {
        reference: { uri: reference, title: 'Source', agent: 'codex' },
        messages: [],
        nextCursor: null,
        warnings: []
      }
    })
    await forwardConversationReference(
      'conversation.read',
      { reference },
      { ownWslHostsOnly: true, signal: controller.signal }
    )
    expect(remote.call.mock.calls.at(-1)?.at(-1)).toEqual({
      signal: controller.signal,
      background: true,
      preparation: { wslStart: 'never', background: true }
    })

    remote.call.mockResolvedValue({
      ok: true,
      result: { uri: reference, title: 'Source', agent: 'codex' }
    })
    await forwardConversationReference(
      'conversation.createReference',
      {
        source: { kind: 'structured', sessionId: 'source', workspaceId: 'workspace' },
        executionHostId: 'runtime:source-host',
        title: 'Source'
      },
      { ownWslHostsOnly: true, signal: controller.signal }
    )
    expect(remote.call.mock.calls.at(-1)?.at(-1)).toEqual({
      signal: controller.signal,
      background: true,
      preparation: { wslStart: 'never', background: true }
    })
  })
})
