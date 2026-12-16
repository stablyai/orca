import { afterEach, expect, it } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function sparingRig(
  readChildWork: () => AgentChildWorkView[]
): Promise<QueuedMessageTestRig> {
  return createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    windsDown: true,
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork }
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      backgroundTaskStops: () => ({
        supportsTaskStop: true,
        supportsStopAll: true,
        turnStopSparesTasks: true
      })
    })
  })
}

const LISTED_TASK = childRecord({
  id: 'bg-agent',
  kind: 'agent',
  providerId: 'task-1',
  stoppable: true
})

it('keeps the agent and its background tasks when Stop interrupts a turn that spares them', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(() => childWork)
  rig = current
  await current.workingSend()
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  expect(child?.phase).toBe('ready')
  childWork = [LISTED_TASK]

  expect(await current.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(current.cancelTurn).toHaveBeenCalledTimes(1)
  // A session-ending Stop queues its wind-down behind the Stop on this lane.
  await current.host.serialize(SESSION, async () => {})

  expect(current.closeSession).not.toHaveBeenCalled()
  expect(current.releaseAcquisition).not.toHaveBeenCalled()
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
})

it('ends the agent on Stop when it also runs work the task strip does not list', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await sparingRig(() => childWork)
  rig = current
  await current.workingSend()
  childWork = [LISTED_TASK]
  // The provider reports a background agent that never made it into the listed tasks.
  const unlisted: AgentChildWorkEvidence = {
    type: 'live',
    observedAt: 1,
    child: {
      handle: { idKind: 'task_id', id: 'task-unlisted' },
      kind: 'agent',
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  }
  current.host.publishChildWorkEvidence(SESSION, [unlisted])

  expect(await current.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  await current.host.serialize(SESSION, async () => {})

  expect(current.closeSession).toHaveBeenCalled()
})
