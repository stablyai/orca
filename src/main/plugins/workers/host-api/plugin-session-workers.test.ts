import type { PluginHostServices } from './plugin-host-method-bindings'
import { executePluginHostCall } from './plugin-host-methods'
import { describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readPluginSessionWorkers } from './plugin-session-workers'

describe('verified native session workers', () => {
  function record(id: string, remote = false) {
    const source = agentSessionRecordFixture()
    return agentSessionConversationView({
      ...source,
      sessionId: id,
      location: { ...source.location, executionHostId: remote ? 'runtime:offline' : 'local' }
    })
  }
  const parent = 'home_actual',
    sibling = 'home_sibling',
    child = 'worker_one',
    other = 'worker_two'
  const privateChat = 'private_chat',
    retired = 'old_worker',
    remote = 'remote_chat'
  const records = [parent, sibling, child, other, privateChat, retired, remote].map((id) =>
    record(id, id === remote)
  )
  const reader = {
    getRecord: (id: string) => records.find((r) => r.sessionId === id) ?? null,
    listRecords: () => records,
    isSessionTabRetired: (id: string) => id === retired
  }
  const link = (creator: string, assignee: string | null, server: string | null = null) => ({
    creatorOrcaSessionId: creator,
    assigneeOrcaSessionId: assignee,
    serverEnvironmentId: server
  })
  function lookup(session: string) {
    return readPluginSessionWorkers(
      session,
      reader,
      () => ({
        listDispatchIdsCreatedBySession: (id) => (id === parent ? ['a', 'b', 'c', 'd'] : []),
        listDispatchLinksByIds: (ids) =>
          ids.length
            ? [
                link(parent, child),
                link(parent, child),
                link(sibling, other),
                link(parent, null),
                link(parent, 'missing_id'),
                link(parent, remote),
                link(parent, privateChat),
                link(parent, retired),
                link(parent, other, 'remote')
              ]
            : []
      }),
      (id) => id !== privateChat
    )
  }
  it('joins only exact dispatch endpoints; siblings in the same workspace, retired, teammate and unreachable chats have no speculative links', () => {
    expect(lookup(parent)).toEqual({
      workers: [
        {
          hostId: 'local',
          parentSessionId: parent,
          parentOrcaSessionId: parent,
          childSessionId: child,
          childOrcaSessionId: child
        }
      ],
      truncated: false
    })
    for (const id of [sibling, privateChat, remote, 'missing_chat']) {
      expect(lookup(id).workers).toEqual([])
    }
  })
})

it('the registered public handler requires the dedicated explicit grant and never exposes provider data', async () => {
  const call = {
    pluginId: 'example.lineage',
    method: 'agent.listSessionWorkers',
    surface: 'worker' as const,
    params: { sessionId: 'home_actual' },
    services: {
      listSessionWorkers: () => ({ workers: [], truncated: false })
    } as unknown as PluginHostServices
  }
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['agent:read'] })
  ).toMatchObject({ ok: false, code: 'capability_denied' })
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['conversation:lineage'] })
  ).toEqual({ ok: true, value: { workers: [], truncated: false } })
})
