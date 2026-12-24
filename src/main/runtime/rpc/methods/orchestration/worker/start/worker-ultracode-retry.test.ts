import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'
import { prepareRemoteOwnedRetryLaunch } from './worker-retry-launch-defaults'

const LAUNCH = { agent: 'claude', model: 'opus', effort: 'max', ultracode: true } as const

describe('worker-start --retry-of an attempt that ran with Ultracode', () => {
  let fixture: WorkerReleaseFixture | undefined
  afterEach(() => {
    fixture?.db.close()
    fixture = undefined
    vi.restoreAllMocks()
  })

  it('carries Ultracode with the model and effort it ran beside, not onto a new model', async () => {
    fixture = createWorkerReleaseFixture()
    const { db, runtime, activeRunId, call } = fixture
    const task = db.createTask({ spec: 'retry with Ultracode', runId: activeRunId }).id
    const start = (choices: Record<string, unknown>) =>
      call('orchestration.workerStart', { task, from: 'term_coord', ...choices })
    const failed = async (started: unknown): Promise<string> => {
      if (!isStartReceipt(started)) {
        throw new Error('expected a worker-start receipt')
      }
      const { dispatchId } = started
      db.settleWorkerReport({ taskId: task, dispatchId, outcome: 'failed', result: 'failed' })
      await call('orchestration.workerRelease', { dispatch: dispatchId })
      return dispatchId
    }
    const launched = () => vi.mocked(runtime.createTerminal).mock.lastCall?.[1]?.launchPreferences

    const first = await failed(await start(LAUNCH))
    for (const refused of [
      { terminal: 'term_worker' },
      { agent: 'codex' },
      { model: 'claude-haiku-4-5' }
    ]) {
      await expect(start({ retryOf: first, ...refused, ultracode: true })).rejects.toMatchObject({
        code: 'invalid_argument'
      })
    }

    const retried = await start({ retryOf: first })
    expect(retried).toMatchObject({ launch: { requested: LAUNCH, effective: LAUNCH } })
    expect(launched()).toMatchObject({ model: 'opus', effort: 'max', ultracode: 'true' })

    await start({ retryOf: await failed(retried), model: 'haiku' })
    expect(launched()).toMatchObject({ model: 'haiku' })
    expect(launched()).not.toHaveProperty('ultracode')
  })

  it('refuses a server too old for an asked-for Ultracode and warns when it drops a carried-over one', async () => {
    const olderServer = async (capability: string) =>
      capability === ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
    await expect(
      prepareRemoteOwnedRetryLaunch(LAUNCH, 'older-peer', olderServer)
    ).rejects.toMatchObject({ code: 'capability_unsupported' })

    const inherited = await prepareRemoteOwnedRetryLaunch(
      { ...LAUNCH, inheritedLaunchPreferences: true },
      'older-peer',
      olderServer
    )
    expect(inherited.params).toMatchObject({ model: undefined, ultracode: undefined })
    expect(inherited.warning).toMatch(/^not carrying over model opus \/ effort max \/ Ultracode /)
  })
})
