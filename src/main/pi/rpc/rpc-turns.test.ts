import { expect, it } from 'vitest'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { PiRpcTurns } from './rpc-turns'

const IDLE = { sessionFile: '/pi/session.jsonl', isStreaming: false, isCompacting: false }
const NOTE = { role: 'custom', customType: 'note', content: 'Indexed', display: true, timestamp: 7 }
const OPEN_TURN = 'p:pi-turns-test:run%3Ag%3A1'

async function settlingTurn() {
  const written: unknown[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: (transition) => {
        written.push(transition)
        return { accepted: true }
      }
    },
    sessionId: 'pi-turns-test',
    agent: 'pi',
    generation: 'g',
    namespace: 'pi-turns-test',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const asked = Promise.withResolvers<void>()
  const state = Promise.withResolvers<typeof IDLE>()
  const turns = new PiRpcTurns({
    lane,
    generation: 'g',
    request: async (command) => {
      if (command !== 'get_state') {
        return {}
      }
      asked.resolve()
      return state.promise
    },
    send: async () => {},
    settled: () => {},
    idle: () => {},
    showsIdleRow: () => false,
    failed: () => {}
  })
  turns.receive({ type: 'agent_start' })
  turns.receive({ type: 'agent_settled' })
  await asked.promise
  return {
    lane,
    turns,
    written,
    answerIdle: async () => {
      state.resolve(IDLE)
      await new Promise(setImmediate)
    }
  }
}

it('ends the turn when an extension message lands before the idle reply', async () => {
  const { lane, turns, written, answerIdle } = await settlingTurn()
  turns.receive({ type: 'message_start', message: NOTE })
  turns.receive({ type: 'message_end', message: NOTE })
  expect(lane.openTurnId).toBe(OPEN_TURN)
  expect(JSON.stringify(written)).toContain('"text":"Indexed"')
  await answerIdle()
  expect(turns.working).toBe(false)
  expect(lane.openTurnId).toBeNull()
})

it('keeps the turn open when an extension message starts a run before the idle reply', async () => {
  const { lane, turns, answerIdle } = await settlingTurn()
  turns.receive({ type: 'agent_start' })
  turns.receive({ type: 'message_start', message: NOTE })
  turns.receive({ type: 'message_end', message: NOTE })
  await answerIdle()
  expect(turns.working).toBe(true)
  expect(lane.openTurnId).toBe(OPEN_TURN)
})
