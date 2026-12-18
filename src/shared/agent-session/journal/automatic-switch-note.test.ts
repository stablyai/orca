import { expect, it } from 'vitest'
import { agentJournalItemKey } from './agent-session-journal-item-key'
import {
  automaticSwitchNoteClientMessageId,
  readAutomaticSwitchMove
} from './automatic-switch-note'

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
