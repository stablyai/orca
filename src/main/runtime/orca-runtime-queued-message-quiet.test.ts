// The runtime's queued-message gate, through the structured host's deps, its own override and the
// lazy bot host, hands the bot group guard the `quiet` a Send now asks with for the steers ahead of
// the card pressed. Any one dropping it would record a failure on the room's turn for a steer the
// person never pressed.
import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from './orca-runtime'
import { OrcaRuntimeWithBotSessionHost } from './orca-runtime-bot-session-host'

const groupGuard = vi.hoisted(() => vi.fn())
vi.mock('./construction/bot-subsystems-slot', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  loadedBotSubsystems: () => ({ assertBotGroupQueuedMessageAllowed: groupGuard })
}))

const SESSION = 'bot-group-member-1'

/** The runtime's override, as the structured host's `assertQueuedMessageAllowed` calls it. */
function runtimeGate(runtime: object, ...args: [string, string, true?]): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the override reads only `this` and its arguments
  const prototype = OrcaRuntimeService.prototype as unknown as {
    assertStructuredQueuedMessageAllowed: (
      sessionId: string,
      messageId: string,
      quiet?: true
    ) => void
  }
  prototype.assertStructuredQueuedMessageAllowed.call(runtime, ...args)
}

it('hands the group guard a quiet ask from a Send now', () => {
  groupGuard.mockReset()
  const runtime = {}
  runtimeGate(runtime, SESSION, 'op-1', true)
  expect(groupGuard).toHaveBeenCalledTimes(1)
  expect(groupGuard).toHaveBeenCalledWith(runtime, SESSION, 'op-1', true)
})

it('still records when the queue hands the card over itself', () => {
  groupGuard.mockReset()
  const runtime = {}
  runtimeGate(runtime, SESSION, 'op-1')
  expect(groupGuard).toHaveBeenCalledTimes(1)
  expect(groupGuard.mock.calls[0]![3]).toBeUndefined()
})

it("passes the structured host's quiet ask on to the runtime's gate", () => {
  const gate = vi.fn()
  const runtime = { assertStructuredQueuedMessageAllowed: gate, pairedBotRosters: {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: building the deps reads only `this` fields set above; the gate is called through them
  const prototype = OrcaRuntimeWithBotSessionHost.prototype as unknown as {
    botStructuredSessionHostDeps: (
      store: () => unknown,
      wire: () => object
    ) => {
      assertQueuedMessageAllowed: (sessionId: string, messageId: string, quiet?: true) => void
    }
  }
  const deps = prototype.botStructuredSessionHostDeps.call(
    runtime,
    () => ({}),
    () => ({})
  )
  deps.assertQueuedMessageAllowed(SESSION, 'op-1', true)
  deps.assertQueuedMessageAllowed(SESSION, 'op-2')
  expect(gate.mock.calls).toEqual([
    [SESSION, 'op-1', true],
    [SESSION, 'op-2', undefined]
  ])
})
