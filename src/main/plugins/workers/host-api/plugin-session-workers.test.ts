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
    isSessionTabRetired: (id: string) => id === retired || id === child,
    isSessionInBackground: (id: string) => id === child
  }
  function lookup(session: string) {
    const link = (id: string, created: string | null = id) => ({
      child: id,
      effects:
        created &&
        JSON.stringify([{ kind: 'terminal', role: 'agent', action: 'created', sessionId: created }])
    })
    return readPluginSessionWorkers(
      session,
      reader,
      () => ({
        listSessionWorkerCandidates: (id) =>
          id === parent
            ? [
                link(child),
                link(child),
                link(other, null),
                link(other, child),
                link('missing_id'),
                link(remote),
                link(privateChat),
                link(retired)
              ]
            : []
      }),
      (id) => id !== privateChat
    )
  }
  it('retains a live background worker but not assignments, mismatched launches, retired, teammate or remote chats', () => {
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
      listSessionWorkers: () => ({ workers: [], truncated: false }),
      resolveActiveWorktreeContext: async () => null,
      listWorktreeTerminals: async () => [],
      listAgentStatuses: () => [],
      sendTerminalText: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      storage: {
        get: () => undefined,
        set: () => ({ ok: true }),
        delete: () => {},
        keys: () => []
      },
      secrets: {
        get: () => ({ ok: true, value: null }),
        set: () => ({ ok: true }),
        delete: () => {},
        protection: () => 'unavailable'
      },
      settings: { getAll: () => ({}), set: () => ({ ok: true }) }
    } satisfies PluginHostServices
  }
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['agent:read'] })
  ).toMatchObject({ ok: false, code: 'capability_denied' })
  expect(
    await executePluginHostCall({ ...call, grantedCapabilities: ['conversation:lineage'] })
  ).toEqual({ ok: true, value: { workers: [], truncated: false } })
})
