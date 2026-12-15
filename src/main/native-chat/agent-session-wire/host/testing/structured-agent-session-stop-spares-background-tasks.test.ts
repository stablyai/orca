import { afterEach, expect, it } from 'vitest'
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

it('keeps the agent and its background tasks when Stop interrupts a turn that spares them', async () => {
  let childWork: AgentChildWorkView[] = []
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    windsDown: true,
    hostDeps: {
      statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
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
  rig = current
  await current.workingSend()
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  expect(child?.phase).toBe('ready')
  childWork = [
    childRecord({ id: 'bg-agent', kind: 'agent', providerId: 'task-1', stoppable: true })
  ]

  expect(await current.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(current.cancelTurn).toHaveBeenCalledTimes(1)
  // A session-ending Stop queues its wind-down behind the Stop on this lane.
  await current.host.serialize(SESSION, async () => {})

  expect(current.closeSession).not.toHaveBeenCalled()
  expect(current.releaseAcquisition).not.toHaveBeenCalled()
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
})
