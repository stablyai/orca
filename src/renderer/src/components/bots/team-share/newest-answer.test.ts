import { expect, it } from 'vitest'
import { NewestAnswer } from './newest-answer'

it('shows no answer from before a change, so a slow read never turns a switch back', () => {
  const answers = new NewestAnswer()
  const quick = answers.ask()
  const slow = answers.ask()
  expect(quick()).toBe(true)
  answers.changed()
  expect(slow()).toBe(false)
  // Asked while the change runs, answered after it: the host may have read before it.
  const during = answers.ask()
  answers.changed()
  expect(during()).toBe(false)
  const after = answers.ask()
  expect(after()).toBe(true)
})

it('shows no older read over a newer one', () => {
  const answers = new NewestAnswer()
  const first = answers.ask()
  const second = answers.ask()
  expect([second(), first()]).toEqual([true, false])
})
