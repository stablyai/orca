import { expect, it, vi } from 'vitest'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerRpc } from '../../app-server/codex-app-server-session'
import { createCodexTurnAcknowledgement } from './codex-thread-read-state'

it('reports a lagging provider and a revision conflict until Codex confirms the observed reply is read', async () => {
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    provider: 'codex',
    providerHandleChain: [
      {
        handle: codexProviderHandle('thread'),
        linkId: 'link',
        origin: 'created',
        mintedAtFence: 1,
        observedAt: 1
      }
    ]
  })
  const request = vi.fn<CodexAppServerRpc['request']>()
  const acknowledge = createCodexTurnAcknowledgement(
    new Map([
      [
        'chat',
        { threadId: 'thread', fence: 1, ended: false, connection: { closed: false, request } }
      ]
    ])
  )
  const unread = {
    thread: { id: 'thread' },
    readState: { revision: 'r1', firstUnread: { type: 'turn', turnId: 'a' } }
  }
  const latest = { data: [{ id: 'a', status: 'completed' }] }
  request
    .mockResolvedValueOnce(unread)
    .mockResolvedValueOnce({ data: [{ id: 'older', status: 'completed' }] })
  expect(await acknowledge(record, 'a')).toBe('retry')

  request
    .mockResolvedValueOnce(unread)
    .mockResolvedValueOnce(latest)
    .mockRejectedValueOnce(
      new CodexAppServerRequestError('thread/readState/update', -32600, 'conflict', undefined, {
        reason: 'readStateConflict'
      })
    )
  expect(await acknowledge(record, 'a')).toBe('retry')

  request
    .mockResolvedValueOnce(unread)
    .mockResolvedValueOnce(latest)
    .mockResolvedValueOnce({ readState: { firstUnread: null, revision: 'r2' } })
  expect(await acknowledge(record, 'a')).toBe('accepted')

  request.mockResolvedValueOnce({
    thread: { id: 'thread' },
    readState: { firstUnread: { type: 'threadStart' }, revision: 'r3' }
  })
  expect(await acknowledge(record, 'a')).toBe('skipped')

  request.mockResolvedValueOnce({ thread: { id: 'thread' } })
  expect(await acknowledge(record, 'a')).toBe('skipped')
})
