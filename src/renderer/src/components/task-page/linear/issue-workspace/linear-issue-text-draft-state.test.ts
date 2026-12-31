import { expect, it } from 'vitest'
import {
  createLinearIssueTextDraftState,
  editLinearDescription,
  endLinearIssueTextSave,
  resolveLinearIssueTextDraftState,
  startLinearIssueTextSave,
  withSentLinearIssueText
} from './linear-issue-text-draft-state'

it.each([
  ['refused', false, { baseDescription: 'old', unconfirmedDescriptions: ['old\n\nfirst'] }],
  ['stored', true, { baseDescription: 'old\n\nfirst', unconfirmedDescriptions: [] }]
])(
  'keeps a save that is %s after its issue was reopened out of what others wrote',
  async (outcome, isStored, start) => {
    const issue = { title: 'Issue', description: 'old' }
    const closed = createLinearIssueTextDraftState(outcome, issue)
    const first = startLinearIssueTextSave(
      outcome,
      'description',
      'old\n\nfirst',
      closed.descriptionEdit
    )
    // The reopened issue shows the text that is still being saved.
    const shown = { ...issue, description: 'old\n\nfirst' }
    const reopened = editLinearDescription(
      createLinearIssueTextDraftState(outcome, shown),
      'old\n\nfirst\n\nsecond'
    )
    const second = startLinearIssueTextSave(
      outcome,
      'description',
      reopened.description,
      reopened.descriptionEdit
    )

    first?.settle(isStored)

    // The merge takes lines of the base that Linear lacks for lines that others removed.
    expect(await second?.start).toEqual(start)
    expect(await reopened.descriptionEdit.start).toEqual(start)
    for (const save of [first, second]) {
      if (save) {
        endLinearIssueTextSave(save)
      }
    }
  }
)

it('sends text that undo brought back after a colleague’s change as typed over the older text', async () => {
  const typed = editLinearDescription(
    createLinearIssueTextDraftState('undo', { title: 'Issue', description: 'old' }),
    'old\n\nmine'
  )
  const theirs = { title: 'Issue', description: 'old, theirs' }
  const changed = resolveLinearIssueTextDraftState(typed, 'undo', theirs)
  const discarded = editLinearDescription(changed, 'old, theirs')
  expect((await discarded.descriptionEdit.start).baseDescription).toBe('old, theirs')

  const undone = editLinearDescription(discarded, 'old\n\nmine')

  // With their text as the base, the save would remove what they wrote.
  expect((await undone.descriptionEdit.start).baseDescription).toBe('old')
})

it.each(['another change', 'a save'])(
  'expires dropped text after %s, when undo would remove newer text',
  (cause) => {
    const issue = { title: 'Issue', description: 'old' }
    const typed = editLinearDescription(createLinearIssueTextDraftState(cause, issue), 'old mine')
    const theirs = { title: 'Issue', description: 'old, theirs' }
    const changed = resolveLinearIssueTextDraftState(typed, cause, theirs)
    const discarded = editLinearDescription(changed, 'old, theirs')
    expect(discarded.expiredDrops).toBe(0)

    if (cause === 'a save') {
      const own = editLinearDescription(discarded, 'old, theirs, own')
      const save = startLinearIssueTextSave(
        cause,
        'description',
        own.description,
        own.descriptionEdit
      )!
      const sent = withSentLinearIssueText(own, save)
      endLinearIssueTextSave(save)
      expect(sent.expiredDrops).toBe(1)
      expect(withSentLinearIssueText(sent, save).expiredDrops).toBe(1)
    } else {
      const again = { title: 'Issue', description: 'old, theirs\n\nmore' }
      expect(resolveLinearIssueTextDraftState(discarded, cause, again).expiredDrops).toBe(1)
    }
  }
)
