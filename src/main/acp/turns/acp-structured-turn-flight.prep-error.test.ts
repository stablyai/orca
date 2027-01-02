import { expect, it } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { AcpPromptRequest, type AcpPromptRequestObserver } from '../protocol/acp-prompt-request'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { AcpTurnFlight } from './acp-structured-turn-flight'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

const SESSION = 'gjc-session'
const BUSY = new AcpAgentError(-32603, 'The session is busy.', {
  code: 'busy',
  reason: 'session_busy'
})

function rig(pause: (call: number) => Promise<undefined>) {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: GAJAE_CODE_ACP_DIALECT,
    numbersMessages: true
  })
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  let pauseCalls = 0
  prompts.makeRoom = () => pause(++pauseCalls)
  const accepted: string[] = []
  const rejected: string[] = []
  const unknown: string[] = []
  const applied: { type: string; clientMessageId?: string }[] = []
  const unsettled = new Set<string>()
  const settled = Promise.withResolvers<void>()
  const sink = {
    accept: (id: string) => {
      if (unsettled.delete(id)) {
        accepted.push(id)
        settled.resolve()
      }
    },
    reject: (id: string) => {
      if (unsettled.delete(id)) {
        rejected.push(id)
        settled.resolve()
      }
    },
    unknown: (id: string) => {
      if (unsettled.delete(id)) {
        unknown.push(id)
        settled.resolve()
      }
    }
  }
  const lane = {
    translator,
    apply: (events: readonly { type: string; clientMessageId?: string }[]) => {
      applied.push(...events)
      for (const event of events) {
        if (event.type === 'input.accepted' && event.clientMessageId) {
          sink.accept(event.clientMessageId)
        }
      }
    },
    openTurnId: null,
    agentTurn: { end: () => false },
    promptTurnIdentity: () => null
  }
  let wirePrompts = 0
  const connection = {
    prompt: (
      _prompt: unknown,
      _meta: unknown,
      _received?: unknown,
      _rejected?: unknown,
      observer?: AcpPromptRequestObserver
    ) =>
      prompts.run(async () => {
        wirePrompts += 1
        throw BUSY
      }, observer)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub reads only deps, sink and steerCancel fields.
  const ctx = {
    deps: {
      connection,
      dialect: GAJAE_CODE_ACP_DIALECT,
      lane,
      now: () => 100,
      withdrawPromptRequests: () => {}
    },
    sink,
    steerCancel: {
      cause: () => null,
      is: () => false,
      isCancelled: () => false,
      request: () => {},
      clear: () => {},
      end: () => false
    },
    isEnded: () => false,
    stopCancel: () => null,
    isPreparingSteers: () => false,
    holdsSteers: () => false,
    markEnded: () => {},
    clearStop: () => {},
    advanceSteers: () => {},
    notifyIdle: () => {}
  } as never as AcpTurnFlightContext
  const flight = new AcpTurnFlight(ctx)
  return {
    translator,
    flight,
    unsettled,
    accepted,
    rejected,
    unknown,
    applied,
    settled,
    wirePrompts: () => wirePrompts
  }
}

const send = (id: string): AcpTurnSend => ({
  clientMessageId: id,
  prompt: [{ type: 'text', text: 'hello' }],
  requestedAt: 10
})

it('settles as rejected when a busy refusal is followed by a preparation error', async () => {
  const r = rig(async (call) => {
    if (call === 1) {
      return undefined
    }
    throw new Error('the agent did not confirm that it paused its work')
  })
  r.unsettled.add('p1')
  r.flight.start(send('p1'))
  await r.settled.promise
  expect(r.wirePrompts()).toBe(1)
  expect(r.accepted).toEqual([])
  expect(r.rejected).toEqual(['p1'])
  expect(r.unknown).toEqual([])
  expect(r.applied.some((event) => event.type === 'input.accepted')).toBe(false)
})

it('rejects cleanly when preparation fails before the first wire attempt', async () => {
  const r = rig(async () => {
    throw new Error('the agent did not confirm that it paused its work')
  })
  r.unsettled.add('p2')
  r.flight.start(send('p2'))
  await r.settled.promise
  expect(r.wirePrompts()).toBe(0)
  expect(r.accepted).toEqual([])
  expect(r.rejected).toEqual(['p2'])
  expect(r.unknown).toEqual([])
  expect(r.applied.some((event) => event.type === 'input.accepted')).toBe(false)
})
