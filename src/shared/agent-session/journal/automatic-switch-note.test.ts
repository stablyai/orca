import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { agentJournalItemKey } from './agent-session-journal-item-key'
import {
  automaticSwitchNoteClientMessageId,
  didLatestAutomaticSwitchMoveTo,
  readAutomaticSwitchMove
} from './automatic-switch-note'

function statusItem(
  clientMessageId: string,
  text: string,
  sequence: number
): AgentJournalRenderItem {
  return {
    itemId: agentJournalItemKey({ provider: 'orca', clientMessageId }),
    revision: 1,
    sequence,
    observedAt: sequence * 1000,
    body: { kind: 'status', text, tone: 'notice' }
  }
}

it('reads a move only from an automatic-switch note that reports one', () => {
  const note = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: automaticSwitchNoteClientMessageId('orca:turn-1')
  })
  const onward = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: `${automaticSwitchNoteClientMessageId('orca:turn-1')}:2`
  })
  const other = agentJournalItemKey({ provider: 'orca', clientMessageId: 'note-1' })
  expect(readAutomaticSwitchMove(note, 'Moved to b@example.test.')).toEqual({
    to: 'b@example.test'
  })
  expect(
    readAutomaticSwitchMove(onward, "a@example.test isn't signed in. Switched to b@example.test.")
  ).toEqual({
    from: 'a@example.test',
    to: 'b@example.test'
  })
  expect(
    readAutomaticSwitchMove(
      note,
      "Claude is out of usage. You only have one Claude account saved, so there's nothing to switch to."
    )
  ).toBeNull()
  expect(readAutomaticSwitchMove(other, 'Moved to b@example.test.')).toBeNull()
  expect(readAutomaticSwitchMove(undefined, 'Moved to b@example.test.')).toBeNull()
})

it('recognizes onward automatic-switch notes in didLatestAutomaticSwitchMoveTo', () => {
  const firstId = automaticSwitchNoteClientMessageId('orca:turn-1')
  const movedToB = statusItem(firstId, 'Moved to b@example.test.', 1)
  const onwardToC = statusItem(
    `${firstId}:2`,
    "b@example.test isn't signed in. Switched to c@example.test.",
    2
  )
  const stoppedAtC = statusItem(
    `${firstId}:3`,
    "c@example.test isn't signed in, and no other Claude account is ready. Sign in to c@example.test to continue.",
    3
  )

  expect(didLatestAutomaticSwitchMoveTo([movedToB], 'b@example.test')).toBe(true)
  expect(didLatestAutomaticSwitchMoveTo([movedToB, onwardToC], 'c@example.test')).toBe(true)
  expect(didLatestAutomaticSwitchMoveTo([movedToB, onwardToC], 'b@example.test')).toBe(false)
  expect(didLatestAutomaticSwitchMoveTo([movedToB, onwardToC, stoppedAtC], 'c@example.test')).toBe(
    false
  )
})
