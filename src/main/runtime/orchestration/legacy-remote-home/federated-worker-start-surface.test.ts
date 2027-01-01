import { describe, expect, it, vi } from 'vitest'
import { startFederatedWorker } from './federated-worker-start'
import type { FederatedWorkerStartRequest } from './federated-worker-start-request'

/** An older server (remote attachment): resolves by name; any call to it would be an effect. */
function request(surface: 'chat' | 'terminal') {
  const callServer = vi.fn(async () => {
    throw new Error('the server must not be asked')
  })
  const bindRunId = vi.fn(() => 'run_1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal runs after server resolution and before any other runtime, DB or Run use.
  const args = {
    params: {
      spec: 'w',
      from: 'term_c',
      on: 'box',
      worktree: 'wt_remote',
      agent: 'claude',
      surface
    },
    runtime: {
      parts: {
        bots: { records: { list: () => [] } },
        orchestration: {
          resolveOrchestrationWorkerServer: async () => ({ name: 'box', environmentId: 'env-1' }),
          callOrchestrationWorkerServer: callServer
        }
      }
    },
    db: {},
    bindRunId,
    taskDeps: undefined,
    orchestrationMutation: { requestId: 'req_1' }
  } as unknown as FederatedWorkerStartRequest
  return { args, callServer, bindRunId }
}

describe('worker-start --on an older server with --surface', () => {
  it('refuses a chat before anything is sent or bound: the attachment starts a terminal', async () => {
    const { args, callServer, bindRunId } = request('chat')

    await expect(startFederatedWorker(args)).rejects.toThrow(/--surface chat can't be honoured/)
    expect(callServer).not.toHaveBeenCalled()
    expect(bindRunId).not.toHaveBeenCalled()
  })

  it('lets --surface terminal through to the server, since that is what runs there', async () => {
    const { args, callServer } = request('terminal')

    await expect(startFederatedWorker(args)).rejects.toThrow(/must not be asked/)
    expect(callServer).toHaveBeenCalled()
  })
})
