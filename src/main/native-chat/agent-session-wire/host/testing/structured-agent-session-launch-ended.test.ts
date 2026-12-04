import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../agent-session-timeline/provider-timeline-plan'
import { recordingStructuredAgentSessionLogger } from './structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

type LaunchEnded = Parameters<NonNullable<StructuredAgentSessionHostDeps['onLaunchEnded']>>[0]

let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

afterEach(async () => {
  lane?.dispose()
  await rig?.dispose()
  lane = undefined
  rig = undefined
})

/** A chat that records every launch the host says is over, and the older hooks that only some
 *  ends reach. */
async function chat(options: { starting?: true } = {}) {
  const ended: LaunchEnded[] = []
  const idleDeaths = vi.fn()
  const requestFailures = vi.fn()
  const current = await createQueuedMessageTestRig({
    restartable: true,
    ...options,
    hostDeps: {
      onLaunchEnded: (launch) => ended.push(launch),
      onIdleProviderDeath: idleDeaths,
      onRequestFailure: requestFailures
    }
  })
  rig = current
  const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  /** The provider of the launch at `fence` exits on its own. */
  const exit = (fence: number, generation: string | null) =>
    current.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      cause: 'unexpected-exit',
      reason: 'provider process exited',
      failure: agentSessionFailureFact('providerExited'),
      fence,
      acquisitionGeneration: generation ?? '',
      observedAt: NOW
    })
  return { current, ended, idleDeaths, requestFailures, child, exit }
}

describe('the host says when a launch is over, however it ended', () => {
  it('when its provider fails to start', async () => {
    const { current, ended, child, exit } = await chat()
    await eventually(() => expect(child()?.phase).toBe('ready'))
    const first = child()!
    await exit(first.fence, first.generation)
    const acquire = vi.spyOn(current.adapter, 'acquire')
    current.failNextStart(new Error('made-up spawn failure'))
    ended.length = 0

    const { result } = current.send('try again', undefined, {
      fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
      internal: true
    })
    await result
    await eventually(() => expect(acquire).toHaveBeenCalledOnce())

    const launched = acquire.mock.calls[0]![0].fence
    expect(launched).toBeGreaterThan(first.fence)
    await eventually(() => expect(ended).toContainEqual({ sessionId: SESSION, fence: launched }))
  })

  it('when its provider dies while starting, which no idle death reports', async () => {
    const { ended, idleDeaths, child, exit } = await chat({ starting: true })
    await eventually(() => expect(child()?.phase).toBe('starting'))
    const starting = child()!
    ended.length = 0

    await exit(starting.fence, starting.generation)

    await eventually(() =>
      expect(ended).toContainEqual({ sessionId: SESSION, fence: starting.fence })
    )
    expect(idleDeaths).not.toHaveBeenCalled()
  })

  it('when its provider dies mid-request, which reports as a failed request', async () => {
    const { current, ended, idleDeaths, requestFailures, child, exit } = await chat()
    await eventually(() => expect(child()?.phase).toBe('ready'))
    const running = child()!
    const sink = providerTimelineSink(current.providerEvents())!
    lane = new AcpStructuredLane({
      sink,
      sessionId: SESSION,
      agent: 'codex',
      agentName: 'Worker',
      generation: running.generation!,
      providerSessionId: 'fixture-thread',
      dialect: OPENCODE_ACP_DIALECT,
      logger: recordingStructuredAgentSessionLogger().logger,
      onInputAccepted: () => {},
      onFailed: (reason) => {
        throw new Error(reason)
      }
    })
    lane.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
    await sink.written?.()
    ended.length = 0

    await exit(running.fence, running.generation)

    await eventually(() => expect(requestFailures).toHaveBeenCalled())
    expect(ended).toContainEqual({ sessionId: SESSION, fence: running.fence })
    expect(idleDeaths).not.toHaveBeenCalled()
  })
})
