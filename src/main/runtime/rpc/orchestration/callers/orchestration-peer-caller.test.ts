import { expect, test } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../dispatcher'
import { ORCHESTRATION_RUN_METHODS } from '../../methods/orchestration/runs/runs'

test('a paired coordinator cannot create a peer Run through a trace read', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_RUN_METHODS })
    const runId = 'run_000000000001'
    const changes = () => db.db.prepare('SELECT total_changes() AS n').get()?.n
    const before = changes()
    const reply = await dispatcher.dispatch(
      {
        id: 'trace',
        authToken: 'test',
        method: 'orchestration.runShow',
        params: { id: runId, trace: true },
        orchestrationPeerRun: { runId, conversationId: 'peerconv_000000000002', label: 'Peer' }
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'peer',
        authenticatedCallerFingerprint: 'peer',
        callerScope: { kind: 'runtime-paired', grants: [] }
      }
    )
    expect(reply).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(changes()).toBe(before)
  } finally {
    db.close()
  }
})
