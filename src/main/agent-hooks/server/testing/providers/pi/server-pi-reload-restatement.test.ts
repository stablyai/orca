import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import type { AgentHookEventPayload } from '../../../../../../shared/agent-hook-listener/listener-event'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = '99999999-9999-4999-8999-999999999999'
const SESSION_FILE = `/tmp/${SESSION}.jsonl`
// Fixed timestamps: the wall clock in a test is a flake source (test-no-wall-clock).
const TURN_COMPLETED_AT = 1_700_000_000_000
const LAUNCHED_AT = 1_700_000_001_000
let server: AgentHookServer
let userDataPath: string

beforeEach(async () => {
  server = new AgentHookServer()
  // A shared userDataPath lets a persisted row restore into the next server, so a "cold" pane
  // would not be cold. Each test gets a fresh store.
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-pi-reload-restatement-'))
  await server.start({ env: 'production', userDataPath })
})

afterEach(() => {
  server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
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
      // Pi names its conversation by session_file; without it the row carries no provider session.
      session_file: SESSION_FILE,
      ...payload
    }),
    '/hook/pi'
  )

// #45906: the reloaded pane restates itself with a silent boundary row. On an in-place reload the
// host still holds the pane's real completion, which must survive that restatement.
it('keeps a real completion row when a boundary restatement lands on it', async () => {
  const finishedAt = TURN_COMPLETED_AT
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

// A launch seed row is a resume placeholder, not an accepted verdict: the reload restatement must
// replace it with a visible row instead of being preserved as the hidden placeholder (#45906).
it('replaces a providerSessionOnly placeholder with a boundary restatement row', async () => {
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    agentType: 'pi',
    providerSession: { key: 'session_id', id: SESSION, transcriptPath: SESSION_FILE },
    launchedAt: LAUNCHED_AT
  })
  expect(rowFor(PANE)?.providerSessionOnly).toBe(true)

  await post({ session_boundary: true })

  const after = rowFor(PANE)
  expect(after?.providerSessionOnly).not.toBe(true)
  expect(after?.payload.state).toBe('done')
  expect(after?.payload.sessionBoundary).toBe(true)
})

// A boundary for a different conversation is a new session, not this pane's reload restatement.
it('replaces the row when the boundary names a different provider session', async () => {
  const finishedAt = TURN_COMPLETED_AT
  await post({ turn_completed_at: finishedAt })
  expect(rowFor(PANE)?.payload.turnCompletedAt).toBe(finishedAt)

  await postHookEvent(
    server,
    buildBody({
      hook_event_name: 'agent_end',
      agent_type: 'pi',
      session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      session_file: '/tmp/other.jsonl',
      session_boundary: true
    }),
    '/hook/pi'
  )

  const after = rowFor(PANE)
  expect(after?.payload.sessionBoundary).toBe(true)
  expect(after?.payload.turnCompletedAt).not.toBe(finishedAt)
})
