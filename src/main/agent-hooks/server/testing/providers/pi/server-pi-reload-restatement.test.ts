import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import type { AgentHookEventPayload } from '../../../../../../shared/agent-hook-listener/listener-event'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = '99999999-9999-4999-8999-999999999999'
let server: AgentHookServer
let userDataSeq = 0

beforeEach(async () => {
  server = new AgentHookServer()
  // A shared userDataPath lets a previous test's persisted row restore into the next server, so a
  // "cold" pane would not be cold. Each test gets its own store.
  await server.start({
    env: 'production',
    userDataPath: `/tmp/orca-pi-reload-restatement-${userDataSeq++}`
  })
})

afterEach(() => {
  server.stop()
})

function rowFor(paneKey: string): AgentHookEventPayload | undefined {
  return server._getStateForTests().lastStatusByPaneKey.get(paneKey)
}

const post = (payload: Record<string, unknown>): Promise<Response> =>
  postHookEvent(
    server,
    buildBody({
      hook_event_name: 'agent_end',
      agent_type: 'pi',
      session_id: SESSION,
      ...payload
    }),
    '/hook/pi'
  )

// #45906: the reloaded pane restates itself with a silent boundary row. On an in-place reload the
// host still holds the pane's real completion, which must survive that restatement.
it('keeps a real completion row when a boundary restatement lands on it', async () => {
  const finishedAt = Date.now() - 5_000
  await post({ turn_completed_at: finishedAt })
  const completed = rowFor(PANE)
  expect(completed?.payload.state).toBe('done')
  expect(completed?.payload.turnCompletedAt).toBe(finishedAt)
  expect(completed?.payload.sessionBoundary).not.toBe(true)

  await post({ session_boundary: true })

  const after = rowFor(PANE)
  expect(after?.payload.state).toBe('done')
  expect(after?.payload.sessionBoundary).not.toBe(true)
  expect(after?.payload.turnCompletedAt).toBe(finishedAt)
})

// A cold reload (host holds nothing) must still produce a visible row, or `orca agent list` stays empty.
it('creates a real row from a boundary restatement when the pane has none', async () => {
  await post({ session_boundary: true })

  const created = rowFor(PANE)
  expect(created?.payload.state).toBe('done')
  expect(created?.providerSessionOnly).not.toBe(true)
  expect(created?.payload.sessionBoundary).toBe(true)
})
