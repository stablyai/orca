import { afterEach, beforeEach, expect, it } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { withDurableRuntimeStore } from '../../../../construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { registerBoundPty } from '../../../../terminal/layout/bind-first-pane.test-fixture'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../orchestration'

let db: OrchestrationDb
let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher
let requests = 0

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  let session = getDefaultWorkspaceSession()
  const store = withDurableRuntimeStore({
    getWorkspaceSession: () => session,
    setWorkspaceSession: (next: WorkspaceSessionState) => {
      session = next
    },
    getSettings: () => ({}),
    flushOrThrow: () => undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method this test reaches.
  runtime = new OrcaRuntimeService(store as never)
  runtime.setOrchestrationDb(db)
  dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
  for (const [name, leafId] of [
    ['a', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    ['b', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
  ]) {
    registerBoundPty(runtime, `pty-${name}`, 'wt', null, {
      tabId: `tab_${name}`,
      leafId,
      terminalHandle: `term_${name}`
    })
  }
})
afterEach(() => db.close())

function runHeldBy(handle: string, leafId: string): string {
  return db.createRun({
    objective: 'o',
    coordinatorHandle: handle,
    coordinatorPaneKey: `tab_old:${leafId}`,
    coordinatorOrcaSessionId: null
  }).id
}

async function use(id: string, from: string) {
  requests += 1
  const response = await dispatcher.dispatch({
    id: `req_${requests}`,
    authToken: 'local',
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationRequestId: `orch_${requests}`,
    method: 'orchestration.runUse',
    params: { id, from }
  })
  expect(response).toMatchObject({ ok: true, result: { run: { coordinator_handle: from } } })
  return response
}

it('calls a coordinator it lost sight of unverifiable, and one still open live', async () => {
  const runId = runHeldBy('term_before_restart', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')

  expect(await use(runId, 'term_a')).toMatchObject({
    result: {
      previousCoordinator: {
        address: 'term_before_restart',
        consumerGeneration: 1,
        liveness: 'unverifiable'
      }
    }
  })
  expect(await use(runId, 'term_b')).toMatchObject({
    result: {
      previousCoordinator: { address: 'term_a', consumerGeneration: 2, liveness: 'live' }
    }
  })
  expect(await use(runId, 'term_b')).not.toHaveProperty('result.previousCoordinator')
})

it('does not name a caller whose own terminal moved to another pane', async () => {
  const runId = runHeldBy('term_a', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
  expect(await use(runId, 'term_a')).not.toHaveProperty('result.previousCoordinator')
})
