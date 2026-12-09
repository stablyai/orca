import { expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { earlierWork } from './worker-earlier-work'

it('does not cut the earlier task inside an emoji', () => {
  const db = new OrchestrationDb(':memory:')
  const task = db.createTask({
    runId: 'run_legacy_local',
    spec: `${'a'.repeat(1999)}😀 and more after it`
  })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    creator: {
      kind: 'session',
      orcaSessionId: testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    },
    assigneeHandle: formatOrcaSessionAddress(
      testOrcaSessionId('22222222-2222-4222-8222-222222222222')
    ),
    maxDepth: 10
  })
  expect(earlierWork(db, dispatch)).toBe(
    `Earlier work on this worker (its conversation could not be reopened):\nEarlier task: ${'a'.repeat(1999)}…`
  )
})
