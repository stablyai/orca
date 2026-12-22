// A queued room turn's guard records a failure on the room's turn when it refuses, unless it is only
// asked whether the card may go, as a Send now asks of the steers ahead of the card pressed.
import { expect, it, vi } from 'vitest'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type { BotGroupRuntime } from './bot-group-runtime'
import { assertGroupQueuedMessageAllowed } from './bot-group-stopped-turn'

const SESSION = 'bot-group-member-1'

/** A room whose member was stopped after the post that queued `op-1`. */
function stoppedRoom() {
  const message = {
    id: 'room-msg-1',
    groupId: 'room-1',
    sequence: 3,
    turns: [{ operationId: 'op-1', sessionId: SESSION, botId: 'bot-0' }]
  }
  const update = vi.fn()
  const changed = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only these
  const groups = {
    store: {
      operationMessage: () => message,
      message: () => message,
      room: () => ({ members: [{ sessionId: SESSION, stoppedThroughSequence: 5 }] }),
      update
    },
    changed,
    runtime: { bots: { list: () => [], enabled: () => true } }
  } as unknown as BotGroupRuntime
  return { groups, update, changed }
}

it('records the refusal on the room turn when the queue hands the card over', () => {
  const { groups, update, changed } = stoppedRoom()
  expect(() => assertGroupQueuedMessageAllowed(groups, SESSION, 'op-1')).toThrow(BotFailureError)
  expect(update).toHaveBeenCalledTimes(1)
  expect(update.mock.calls[0]![0].turns[0]).toMatchObject({ operationId: 'op-1' })
  expect(update.mock.calls[0]![0].turns[0].error).toEqual(expect.any(String))
  expect(changed).toHaveBeenCalledWith('room-1')
})

it('records nothing when only asked quietly, and still refuses', () => {
  const { groups, update, changed } = stoppedRoom()
  expect(() => assertGroupQueuedMessageAllowed(groups, SESSION, 'op-1', true)).toThrow(
    BotFailureError
  )
  expect(update).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
})
