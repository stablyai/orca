import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type { WorkerDockPresence } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { WorkerDockEntry, WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import { useMobileWorkerDock } from './use-mobile-worker-dock'

const SESSION = '11111111-1111-4111-8111-111111111111'
const PARTY = `orca_session_id:${SESSION}`

function snapshot(): WorkerDockSnapshot {
  const id = JSON.stringify(['env_server', SESSION, 'worker', 'ctx_remote'])
  const row: WorkerDockEntry = {
    kind: 'worker',
    id,
    dispatchId: 'ctx_remote',
    source: SESSION,
    name: 'work',
    title: 'Settle ctx_remote',
    agent: 'claude',
    model: null,
    state: 'unavailable',
    changedAt: 1_790_000_000_000,
    startedAt: 1_790_000_000_000,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: false,
    ownerActionsAvailable: false
  }
  return {
    revision: 1,
    expired: false,
    identities: [
      {
        kind: 'worker',
        id,
        dispatchId: 'ctx_remote',
        state: 'unavailable',
        changedAt: 1_790_000_000_000,
        ownerActionsAvailable: false,
        hasModel: false,
        settlement: null
      }
    ],
    rows: [row],
    anchor: id
  }
}

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

function mountDock(options: {
  client: FakeRpcClient
  presence?: WorkerDockPresence
  connState?: ConnectionState
}) {
  const seen: { rows: readonly WorkerDockEntry[] } = { rows: [] }
  function Harness() {
    seen.rows = useMobileWorkerDock({
      client: options.client,
      connState: options.connState ?? 'connected',
      sessionId: SESSION,
      presence: options.presence
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return seen
}

it('shows a paired-server worker when the host presence says the dock is closed', () => {
  const client = createFakeRpcClient()
  const seen = mountDock({ client, presence: { revision: '1:1', open: false } })
  expect(client.streams.map((stream) => stream.method)).toEqual([
    'orchestration.workerDockSubscribe'
  ])
  act(() => client.streams[0]!.emit(snapshot()))
  expect(seen.rows.map((row) => row.dispatchId)).toEqual(['ctx_remote'])
})

it('shows a paired-server worker found by a cold read when no presence was sent', async () => {
  const client = createFakeRpcClient()
  const seen = mountDock({ client })
  expect(client.requests.map((request) => request.method)).toEqual(['orchestration.workerDockRead'])
  expect(client.requests[0]!.args[1]).toMatchObject({
    party: PARTY,
    includeRows: true,
    currentOnly: true
  })
  await act(async () => {
    client.requests[0]!.resolve(rpcSuccess('probe-1', snapshot()))
    await Promise.resolve()
  })
  expect(client.streams.map((stream) => stream.method)).toEqual([
    'orchestration.workerDockSubscribe'
  ])
  expect(seen.rows.map((row) => row.dispatchId)).toEqual(['ctx_remote'])
})
