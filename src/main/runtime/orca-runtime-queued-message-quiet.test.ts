// The runtime's queued-message gate, through its own override and the lazy bot host, hands the bot
// group guard the `quiet` a Send now asks with for the steers ahead of the card pressed. Either one
// dropping it would record a failure on the room's turn for a steer the person never pressed.
import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from './orca-runtime'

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
