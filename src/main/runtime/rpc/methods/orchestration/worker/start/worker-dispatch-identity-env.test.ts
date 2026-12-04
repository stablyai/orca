import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCA_DISPATCH_ID_ENV,
  ORCA_TASK_ID_ENV
} from '../../../../../../../shared/orchestration/worker-identity-env'
import { withHostAccountLaunchEnv } from '../../../../../terminal/launch/runtime-agent-terminal-startup'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

describe('worker-start dispatch identity env', () => {
  let activeDb: WorkerReleaseFixture['db'] | null = null

  afterEach(() => {
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  // #53938: hooks classify their process by these variables, so a worker terminal carries them.
  it('stamps ORCA_DISPATCH_ID and ORCA_TASK_ID on the worker terminal create', async () => {
    const base = createWorkerReleaseFixture()
    activeDb = base.db
    const { db, runtime, activeRunId } = base
    vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => ({
      handle: 'term_worker_env',
      worktreeId: 'repo::worktree',
      title: options?.title ?? 'worker'
    }))

    const task = db.createTask({ spec: 'identity env task', runId: activeRunId })
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('orchestration.workerStart not found')
    }
    const callStart = (params: Record<string, unknown>, ctx: RpcContext = { runtime }) =>
      method.handler(method.params ? method.params.parse(params) : undefined, ctx)
    const started = await callStart({ task: task.id, from: 'term_coord', agent: 'codex' })
    if (!isStartReceipt(started)) {
      throw new Error('expected worker-start receipt')
    }

    const workerTerminalOptions = vi.mocked(runtime.createTerminal).mock.calls.at(-1)?.[1]
    expect(workerTerminalOptions).toMatchObject({
      orchestrationEnv: {
        [ORCA_DISPATCH_ID_ENV]: started.dispatchId,
        [ORCA_TASK_ID_ENV]: task.id
      }
    })
  })

  // A caller env recipe must not pass a non-worker process off as a worker (#53938).
  it('keeps the dispatch identity of Orca ahead of a spoofing caller env', () => {
    const merged = withHostAccountLaunchEnv(
      {
        env: { [ORCA_DISPATCH_ID_ENV]: 'spoofed_dispatch' },
        orchestrationEnv: { [ORCA_DISPATCH_ID_ENV]: 'real_dispatch', [ORCA_TASK_ID_ENV]: 'task_1' }
      },
      { launchAgent: 'codex' },
      { ACCOUNT_HOME: '/accounts' }
    )
    expect(merged.env).toMatchObject({
      [ORCA_DISPATCH_ID_ENV]: 'real_dispatch',
      [ORCA_TASK_ID_ENV]: 'task_1'
    })
  })

  it('sets no dispatch identity on a launch without orchestration env', () => {
    const merged = withHostAccountLaunchEnv(
      { env: { FOO: '1' } },
      { launchAgent: 'codex' },
      {
        ACCOUNT_HOME: '/accounts'
      }
    )
    expect(merged.env?.[ORCA_DISPATCH_ID_ENV]).toBeUndefined()
    expect(merged.env?.[ORCA_TASK_ID_ENV]).toBeUndefined()
  })
})
