import { afterEach, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentSessionPromptAttention } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import { HOST_TEST_LOCATION } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { chatWorkerTurnStopReporter } from './chat-worker-turn-stops'

const SESSION = testOrcaSessionId('2f6d8b13-4a7c-4e95-b1d0-9c3e5a7f2b48')

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

const prompt = (promptId: string): AgentSessionPromptAttention => ({
  scope: HOST_TEST_LOCATION,
  sessionId: SESSION,
  promptId,
  raisedAt: 1
})

it('reports each of two prompts that are waiting at the same time', async () => {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.runs.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = database.tasks.createTask({ runId: run.id, spec: 'work' })
  createRootDispatch(database, task.id, formatOrcaSessionAddress(SESSION))
  const reads = new Map([
    ['prompt-1', Promise.withResolvers<null>()],
    ['prompt-2', Promise.withResolvers<null>()]
  ])
  const reporter = chatWorkerTurnStopReporter(
    { getDb: () => database, isWaitingForMail: () => false, notify: () => {} },
    undefined,
    async (_sessionId, promptId) => reads.get(promptId)?.promise ?? null
  )
  const status = () => ({ status: 'idle' as const, lastAssistantMessage: undefined })

  const first = reporter.onTurnAttention({ type: 'prompt', prompt: prompt('prompt-1') }, status)
  const second = reporter.onTurnAttention({ type: 'prompt', prompt: prompt('prompt-2') }, status)
  reads.get('prompt-1')?.resolve(null)
  reads.get('prompt-2')?.resolve(null)
  await Promise.all([first, second])
  reporter.stop()

  expect(
    database.runDeliveries
      .getUnreadRunMailbox(run.id, 100, ['escalation'])
      .map(({ subject }) => subject)
  ).toEqual(['Worker is waiting on a prompt', 'Worker is waiting on a prompt'])
})
