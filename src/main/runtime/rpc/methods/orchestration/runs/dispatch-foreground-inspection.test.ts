import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { TERMINAL_QUERY_METHODS } from '../../terminal/terminal-query-methods'
import { clientOnlyUnverifiableInspection } from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

const harness = createOrchestrationRpcHarness()
afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

it('both dispatch injection and requested terminal status report failed inspection while a shell stays verifiable', async () => {
  const { db, runtime, ctx } = harness.setup()
  const terminal = 'term_worker'
  vi.spyOn(runtime, 'isTerminalRunningAgent').mockResolvedValue(false)
  vi.spyOn(runtime, 'getTerminalAgentStatus').mockResolvedValue({
    handle: terminal,
    isRunningAgent: false,
    status: null
  })
  const inspect = vi
    .spyOn(runtime, 'inspectTerminalProcess')
    .mockResolvedValue(clientOnlyUnverifiableInspection('old_host'))
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_QUERY_METHODS })
  const status = (inspectForegroundOnAbsence?: true) =>
    rpc.dispatch({
      id: 'read',
      authToken: 'test',
      method: 'terminal.agentStatus',
      params: { terminal, inspectForegroundOnAbsence }
    })
  const task = db.createTask({ spec: 'leave this task unassigned' })
  const inject = () =>
    harness.call('orchestration.dispatch', { task: task.id, to: terminal, inject: true }, ctx)
  await expect(status()).resolves.toMatchObject({
    ok: true,
    result: { agentStatus: { handle: terminal, isRunningAgent: false } }
  })
  await expect(status(true)).resolves.toMatchObject({
    ok: true,
    result: { agentStatus: { isRunningAgent: false, presenceEvidence: 'unverified' } }
  })
  await expect(inject()).rejects.toMatchObject({
    code: 'inject_rejected',
    data: { reason: 'agent_status_unavailable' }
  })
  inspect.mockResolvedValue({ foregroundProcess: 'bash', hasChildProcesses: false })
  await expect(inject()).rejects.toMatchObject({
    code: 'inject_rejected',
    data: { reason: 'no_agent_detected' }
  })
  await expect(status(true)).resolves.toMatchObject({
    ok: true,
    result: { agentStatus: { isRunningAgent: false, presenceEvidence: 'shell' } }
  })
  inspect.mockResolvedValue({ foregroundProcess: 'codex', hasChildProcesses: true })
  await expect(status(true)).resolves.toMatchObject({
    ok: true,
    result: { agentStatus: { isRunningAgent: false, presenceEvidence: 'unverified' } }
  })
  expect(db.getTask(task.id)?.status).toBe('ready')
})
