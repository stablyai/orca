import { expect, it, vi } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { AcpPromptRequest } from '../protocol/acp-prompt-request'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpTurnFlight } from './acp-structured-turn-flight'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

const SESSION = 'gjc-session'
const send = (id: string, text: string): AcpTurnSend => ({
  clientMessageId: id,
  prompt: [{ type: 'text', text }],
  requestedAt: 10
})
const update = (body: Record<string, unknown>) => ({ sessionId: SESSION, update: body })
const chunk = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

function rig() {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: GAJAE_CODE_ACP_DIALECT,
    numbersMessages: true
  })
  const applied: unknown[] = []
  const accepted: string[] = []
  const deferred = <T>() => Promise.withResolvers<T>()
  const idle = deferred<boolean>()
  const wire = deferred<{ stopReason: 'end_turn' }>()
  const wireStarted = deferred<void>()
  const resumes: string[] = []
  const prompts = new AcpPromptRequest(GAJAE_CODE_ACP_DIALECT.promptBusy)
  prompts.makeRoom = async () => ({
    confirmStopped: () => idle.promise,
    idle: () => idle.promise,
    resume: async () => {
      resumes.push('resume')
    }
  })
  const connection = {
    prompt: (
      _prompt: unknown,
      _meta: unknown,
      received?: (value: { stopReason: 'end_turn' }) => void,
      _rejected?: (error: unknown) => void,
      observer?: Parameters<AcpPromptRequest['run']>[1]
    ) =>
      prompts.run(async () => {
        wireStarted.resolve()
        const answer = await wire.promise
        received?.(answer)
        return answer
      }, observer)
  }
  const lane = {
    translator,
    apply: (events: readonly unknown[]) => applied.push(...events),
    openTurnId: null,
    agentTurn: { end: () => false },
    promptTurnIdentity: () => null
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
    sink: {
      accept: (id: string) => accepted.push(id),
      reject: () => {},
      unknown: () => {}
    },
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
  return { translator, flight, prompts, idle, wire, wireStarted, resumes, accepted }
}

const textItems = (events: readonly Record<string, unknown>[]) =>
  events.flatMap((event) =>
    event.type === 'text.delta' && event.channel === 'assistant' ? [JSON.stringify(event.item)] : []
  )

it('opens the prompt turn only at the wire send and resumes paused work before its prompt goes out', async () => {
  const r = rig()
  // An agent-started turn already printed its first part.
  r.translator.notification('_orca/silent_turn', {}, 1000)
  const old = textItems(r.translator.notification('session/update', chunk('old '), 1001))
  r.flight.start(send('p', 'PING'))
  await Promise.resolve()
  expect(r.translator.prompts.current).toBeUndefined()
  // The old turn keeps streaming while the prompt waits for room.
  const tail = textItems(r.translator.notification('session/update', chunk('tail '), 1002))
  r.idle.resolve(true)
  await r.wireStarted.promise
  expect(r.translator.prompts.current).toMatchObject({ clientMessageId: 'p', opened: true })
  expect(r.resumes).toEqual(['resume'])
  // The prompt's own reply streams before its answer arrives.
  r.translator.notification('session/update', chunk('echo'), 1003)
  r.translator.notification(
    'session/update',
    update({
      sessionUpdate: 'session_info_update',
      updatedAt: '2026-01-01T00:00:00Z',
      _meta: { gjcPhase: 'working' }
    }),
    1004
  )
  const answer = textItems(r.translator.notification('session/update', chunk('pong '), 1005))
  expect(answer[0]).not.toBe(tail[0])
  r.wire.resolve({ stopReason: 'end_turn' })
  await vi.waitFor(() => expect(r.accepted).toEqual(['p']))
  await vi.waitFor(() => expect(r.resumes).toEqual(['resume']))
  // The next continuation starts in its own turn after the prompt turn ended.
  r.translator.notification('_orca/silent_turn', {}, 1010)
  const next = textItems(r.translator.notification('session/update', chunk('next '), 1011))
  expect(next[0]).not.toBe(answer[0])
  expect(tail[0]).toBe(old[0])
})
