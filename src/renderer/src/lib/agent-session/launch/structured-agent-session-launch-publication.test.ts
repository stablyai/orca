// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  created: new Set<string>(),
  inventories: 0,
  histories: 0,
  listed: ['refused', 'uncertain', 'created']
}))
vi.mock(
  '@/runtime/native-chat/tab-inventory/structured-session-tab-inventory',
  async (original) => ({
    ...(await original<object>()),
    readStructuredSessionTabInventory: async () => {
      host.inventories += 1
      return [
        {
          worktree: 'wt',
          tabs: host.listed.map((sessionId) => ({
            type: 'agent-session',
            sessionId
          }))
        }
      ]
    }
  })
)
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', async (original) => ({
  ...(await original<object>()),
  callStructuredAgentSession: async (
    _target: unknown,
    method: string,
    params: { sessionId: string }
  ) => {
    host.histories += 1
    if (method === 'agentSession.history' && host.created.has(params.sessionId)) {
      return { ok: true, page: { fence: 3, submissions: [], window: {} } }
    }
    throw new Error('recordMissing')
  }
}))

import { writeStructuredAgentLaunchRecord } from './structured-agent-session-launch-persistence'
import { markStructuredAgentSessionLaunchesPublished } from './structured-agent-session-launch-publication'
// Loaded lazily in the app; loading it here keeps the cold import out of the wait below.
import './structured-agent-session-launch-publication-confirmation'
import { getStructuredAgentSessionLaunchLifecycle } from './structured-agent-session-launch-registry'

function saveLaunch(sessionId: string, lifecycle: 'failed' | 'visibility-unknown'): void {
  writeStructuredAgentLaunchRecord({
    sessionId,
    agent: 'gemini',
    executionHostId: 'local',
    clientOperationId: `op-${sessionId}`,
    payloadFingerprint: 'f',
    expectedRuntimeFence: null,
    lifecycle,
    ...(lifecycle === 'failed' ? { failedAt: 1 } : {})
  })
}

// A saved launch that a tab listing wipes leaves "Orca can't find this chat" in place of its Retry.
it('keeps a start with no chat behind it when the host lists its tab', async () => {
  saveLaunch('refused', 'failed')
  saveLaunch('uncertain', 'visibility-unknown')
  saveLaunch('created', 'visibility-unknown')
  host.created.add('created')

  markStructuredAgentSessionLaunchesPublished(
    'local',
    ['refused', 'uncertain', 'created'].map((sessionId) => ({ worktreeId: 'wt', sessionId }))
  )

  await vi.waitFor(
    () => expect(getStructuredAgentSessionLaunchLifecycle('wt', 'created')).toBe('published'),
    { timeout: 3_000 }
  )
  expect(getStructuredAgentSessionLaunchLifecycle('wt', 'refused')).toBe('failed')
  expect(getStructuredAgentSessionLaunchLifecycle('wt', 'uncertain')).toBe('visibility-unknown')
})

// Every listing a busy host publishes would otherwise read all its tabs again for each such launch.
it.each([10, 100])(
  'reads one history row each for %i uncertain launches in a listing',
  async (count) => {
    const published = Array.from({ length: count }, (_, index) => ({
      worktreeId: 'wt',
      sessionId: `many-${count}-${index}`
    }))
    published.forEach(({ sessionId }) => saveLaunch(sessionId, 'visibility-unknown'))
    host.listed = published.map(({ sessionId }) => sessionId)
    host.inventories = 0
    host.histories = 0

    markStructuredAgentSessionLaunchesPublished('local', published)
    markStructuredAgentSessionLaunchesPublished('local', published)

    await vi.waitFor(() => expect(host.histories).toBeGreaterThanOrEqual(count))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect({ inventories: host.inventories, histories: host.histories }).toEqual({
      inventories: 0,
      histories: count
    })
  }
)
