import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayAgentHookServer } from '../../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const CONNECTION = 'wsl:Ubuntu'
const SESSION = { session_id: 'pi-1', session_file: '/home/me/.pi/pi-1.jsonl' }
const OTHER_SESSION = { session_id: 'pi-2', session_file: '/home/me/.pi/pi-2.jsonl' }
const NO_SESSION = { session_id: undefined, session_file: undefined }
const child = (id: string) => ({ id, state: 'working', startedAt: 1 })
const update = (id: string) => ({ hook_event_name: 'subagents_update', subagents: [child(id)] })

let endpointDir: string
let desktop: AgentHookServer
let relay: RelayAgentHookServer

async function startRelay(): Promise<void> {
  desktop.beginRemoteRelaySession(CONNECTION)
  relay = new RelayAgentHookServer({
    endpointDir,
    forward: (envelope) => desktop.ingestRemote(JSON.parse(JSON.stringify(envelope)), CONNECTION)
  })
  await relay.start()
}

async function post(payload: Record<string, unknown>, worktreeId = 'wt-1') {
  const { port, token } = relay.getCoordinates()
  const response = await fetch(`http://127.0.0.1:${port}/hook/pi`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Connection: 'close',
      'X-Orca-Agent-Hook-Token': token
    },
    body: JSON.stringify(buildBody({ ...SESSION, ...payload }, { worktreeId }))
  })
  expect(response.status).toBe(204)
  return desktop.getStatusSnapshotForPane(PANE)[0]
}

beforeEach(async () => {
  endpointDir = mkdtempSync(join(tmpdir(), 'relay-pi-restart-'))
  desktop = new AgentHookServer()
  await desktop.start({ env: 'production' })
  await startRelay()
  await post({ hook_event_name: 'before_agent_start', prompt: 'refactor', model: 'm-1' })
  await post({ hook_event_name: 'agent_start', model: 'm-1', subagents: [child('child-1')] })
  relay.stop()
  await startRelay()
})

afterEach(() => {
  vi.useRealTimers()
  relay.stop()
  desktop.stop()
  rmSync(endpointDir, { recursive: true, force: true })
})

it('applies Pi changes from a restarted relay only to the row the desktop holds for that session', async () => {
  expect(await post({ ...update('child-2'), ...OTHER_SESSION })).toMatchObject({
    prompt: 'refactor',
    subagents: [{ id: 'child-1' }]
  })
  expect(await post(update('child-2'))).toMatchObject({
    state: 'working',
    prompt: 'refactor',
    subagents: [{ id: 'child-2' }]
  })
  expect(
    await post({ hook_event_name: 'model_select', model: 'm-2', subagents: [child('child-2')] })
  ).toMatchObject({
    state: 'working',
    prompt: 'refactor',
    model: 'm-2',
    subagents: [{ id: 'child-2' }]
  })
  // OMP stamps its model on every post, so this one can stand in for a lost model_select.
  expect(await post({ ...update('child-2'), model: 'm-2b' })).toMatchObject({
    model: 'm-2b',
    subagents: [{ id: 'child-2' }]
  })
  expect(await post(update('child-2'))).toMatchObject({ model: 'm-2b' })
  // The relay never saw this turn, so it has nothing true to replay.
  expect(relay.replayCachedPayloadsForPanes()).toBe(0)

  expect(await post({ hook_event_name: 'agent_end' })).toMatchObject({ state: 'done' })
  // A finished turn stays finished: the placeholder's `working` is never the row's state.
  relay.stop()
  await startRelay()
  expect(await post({ hook_event_name: 'model_select', model: 'm-3' })).toMatchObject({
    state: 'done',
    model: 'm-3'
  })

  // A dismissed row stays gone.
  desktop.clearPaneState(PANE)
  expect(await post(update('child-2'))).toBeUndefined()
})

it('refreshes the row without restarting its turn or losing the identity it is matched by', async () => {
  const stateStartedAt = desktop.getStatusSnapshotForPane(PANE)[0]?.stateStartedAt
  const repostedAt = Date.now() + 10 * 60_000
  vi.useFakeTimers({ toFake: ['Date'], now: repostedAt })
  const kept = {
    evidenceObservedAt: repostedAt,
    stateStartedAt,
    worktreeId: 'wt-1',
    providerSession: { id: 'pi-1' },
    subagents: [{ id: 'child-2' }]
  }
  expect(await post({ ...update('child-2'), ...NO_SESSION }, '')).toMatchObject(kept)
  vi.setSystemTime(repostedAt + 10 * 60_000)
  expect(await post({ ...update('child-3'), ...OTHER_SESSION })).toMatchObject(kept)
  expect(await post(update('child-3'), 'wt-2')).toMatchObject(kept)
})

it('takes back a row the curl fallback posted to the desktop only with proof of the same session', async () => {
  const fallback = await postHookEvent(
    desktop,
    buildBody({ ...SESSION, ...update('child-2') }),
    '/hook/pi'
  )
  expect(fallback.status).toBe(204)
  const unstamped = { connectionId: null, subagents: [{ id: 'child-2' }] }
  expect(desktop.getStatusSnapshotForPane(PANE)[0]).toMatchObject(unstamped)

  expect(await post({ ...update('child-3'), ...OTHER_SESSION })).toMatchObject(unstamped)
  expect(await post({ ...update('child-3'), ...NO_SESSION })).toMatchObject(unstamped)
  expect(await post(update('child-3'), 'wt-2')).toMatchObject(unstamped)

  expect(await post(update('child-3'))).toMatchObject({
    connectionId: CONNECTION,
    state: 'working',
    prompt: 'refactor',
    subagents: [{ id: 'child-3' }]
  })
})
