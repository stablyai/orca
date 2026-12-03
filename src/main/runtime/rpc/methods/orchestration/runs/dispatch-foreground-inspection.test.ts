import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { inspectPtyProviderProcess } from '../../../../../providers/pty/process-inspection'
import { getTerminalAgentStatusWithEvidence } from '../../../terminal/terminal-agent-absence'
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

it.each(['controller', 'provider'])(
  'keeps a legacy %s shell when its optional child-process census never replies',
  async (layer) => {
    const { runtime } = harness.setup()
    const handle = 'term_legacy'
    vi.spyOn(runtime, 'resolveLiveLeafForHandle').mockReturnValue({ ptyId: 'pty-legacy' })
    vi.spyOn(runtime, 'getTerminalAgentStatus').mockResolvedValue({
      handle,
      isRunningAgent: false,
      status: null
    })
    const children = Promise.withResolvers<boolean>()
    const reader = {
      getForegroundProcess: async () => 'zsh',
      hasChildProcesses: () => children.promise
    }
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      ...reader,
      ...(layer === 'provider'
        ? {
            inspectProcess: (id: string, options?: { foregroundOnly?: boolean }) =>
              inspectPtyProviderProcess(reader, id, options)
          }
        : {})
    })
    vi.useFakeTimers()
    try {
      const status = getTerminalAgentStatusWithEvidence(runtime, handle)
      await vi.advanceTimersByTimeAsync(1050)
      await expect(status).resolves.toMatchObject({
        isRunningAgent: false,
        presenceEvidence: 'shell'
      })
      await expect(
        runtime.inspectTerminalProcess(handle, { foregroundOnly: true })
      ).resolves.toEqual({
        foregroundProcess: 'zsh',
        hasChildProcesses: true,
        childProcessEvidence: 'unverifiable'
      })
      const full = runtime.inspectTerminalProcess(handle)
      children.resolve(false)
      await expect(full).resolves.toEqual({ foregroundProcess: 'zsh', hasChildProcesses: false })
    } finally {
      vi.useRealTimers()
    }
  }
)
