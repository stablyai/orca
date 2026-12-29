import { afterEach, expect, it, vi } from 'vitest'
import type * as BotReadFor from '../../../../../../bots/turns/bot-read-for'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const { startedWorkIsFor, startFederatedWorker } = vi.hoisted(() => ({
  startedWorkIsFor: vi.fn(),
  startFederatedWorker: vi.fn()
}))
vi.mock('../../../../../../bots/turns/bot-read-for', async (original) => ({
  ...(await original<typeof BotReadFor>()),
  startedWorkIsFor
}))
vi.mock('../../../../../orchestration/legacy-remote-home/federated-worker-start', () => ({
  startFederatedWorker
}))

const SESSION = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const ADDRESS = formatOrcaSessionAddress(SESSION)
const DANA = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  workspaceId: 'T1',
  role: 'member'
}

afterEach(() => vi.restoreAllMocks())

it('keeps whom the turn is for on the worker it starts, here and on another computer', async () => {
  const { db, runtime } = createWorkerReleaseFixture()
  startedWorkIsFor.mockResolvedValue([DANA])
  startFederatedWorker.mockRejectedValue(new Error('stops at the other computer'))
  const ctx = {
    runtime,
    orchestrationCaller: {
      address: ADDRESS,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: SESSION,
      sessionId: SESSION,
      workspaceId: 'repo::worktree'
    }
  }
  try {
    const receipt = await startWorker(
      { from: ADDRESS, spec: 'Read the guide', terminal: 'term_worker' },
      ctx
    )
    expect(startedWorkIsFor).toHaveBeenCalledWith(runtime, SESSION)
    const { dispatchId } = isStartReceipt(receipt) ? receipt : { dispatchId: '' }
    expect(JSON.parse(db.dispatches.getDispatchContextById(dispatchId)!.acts_for!)).toEqual([DANA])

    await expect(
      startWorker({ from: ADDRESS, spec: 'Read the guide', agent: 'claude', on: 'env_s' }, ctx)
    ).rejects.toThrow('stops at the other computer')
    expect(startFederatedWorker).toHaveBeenCalledWith(
      expect.objectContaining({ startedFor: [DANA] })
    )
  } finally {
    db.close()
  }
})
