import { describe, expect, it } from 'vitest'
import type { StructuredAgentSessionSinkAdmission } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { JsonlRpcTimelineLane } from './timeline-lane'

function createLane(admit: () => StructuredAgentSessionSinkAdmission) {
  const failures: string[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: () => admit()
    },
    sessionId: 'timeline-lane-test',
    agent: 'pi',
    generation: 'gen-1',
    namespace: 'timeline-lane-test',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: (reason) => {
      failures.push(reason)
    }
  })
  return { lane, failures }
}

describe('JsonlRpcTimelineLane finalize', () => {
  it('fires onFailed only once with the sink reason when session.ended is rejected as closed', () => {
    let admission: StructuredAgentSessionSinkAdmission = { accepted: true }
    const { lane, failures } = createLane(() => admission)
    lane.apply([{ type: 'turn.open', turn: 'run:gen-1:1', at: 1 }])

    admission = { accepted: false, reason: 'closed' }
    lane.finalize({ type: 'session.ended', at: 2, outcome: 'interrupted' })

    expect(failures).toEqual(['closed'])
  })

  it('reports final timeline transfer failure when session.ended hits backpressure', () => {
    let admission: StructuredAgentSessionSinkAdmission = { accepted: true }
    const { lane, failures } = createLane(() => admission)
    lane.apply([{ type: 'turn.open', turn: 'run:gen-1:1', at: 1 }])

    admission = { accepted: false, reason: 'backpressure' }
    lane.finalize({ type: 'session.ended', at: 2, outcome: 'interrupted' })

    expect(failures).toEqual(['Agent final timeline could not be transferred'])
  })
})
