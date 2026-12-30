import { expect, it } from 'vitest'
import { changeQuestions, type SavedQuestion } from './saved-questions'

const first: SavedQuestion = {
  id: 'a',
  source: 10,
  revision: 1,
  epoch: 'original',
  text: 'Question'
}
const other = { ...first, id: 'b', source: 11 }

it('keeps intentional duplicates but not a replay of the same composer revision', () => {
  const saved = changeQuestions([first], { kind: 'append', item: other })
  const replay = changeQuestions(saved, { kind: 'append', item: { ...other, id: 'retry' } })
  expect(replay.map((row) => row.id)).toEqual(['a', 'b'])
})

it('rejects a stale click after edit or context replacement and a second send from another window', () => {
  const edited = changeQuestions([first], { kind: 'edit', item: first, text: 'Changed' })
  const claim = {
    kind: 'claim',
    item: first,
    epoch: first.epoch,
    floor: 0,
    operation: 'op'
  } as const
  expect(() => changeQuestions(edited, claim)).toThrow('Draft changed')
  expect(() => changeQuestions([first], { ...claim, epoch: 'new' })).toThrow('Cannot send')
  expect(() => changeQuestions([first], { ...claim, floor: 1 })).toThrow('Cannot send')
  expect(changeQuestions([{ ...first, sequence: 1 }], { ...claim, floor: 1 })[0].operation).toBe(
    'op'
  )
  const held = changeQuestions([first, other], claim)
  expect(() => changeQuestions(held, { ...claim, operation: 'second' })).toThrow('Draft changed')
  expect(() => changeQuestions(held, { kind: 'remove', item: first })).toThrow('Draft changed')
  const moved = changeQuestions(held, { kind: 'move', item: other, to: 'a' })
  expect(() =>
    changeQuestions(moved, { kind: 'accepted', item: held[0], operation: 'other' })
  ).toThrow('Delivery changed')
  expect(changeQuestions(moved, { kind: 'accepted', item: held[0], operation: 'op' })).toEqual([
    other
  ])
  expect(changeQuestions(moved, { kind: 'release', item: held[0], operation: 'op' })).toEqual([
    other,
    { ...first, revision: 3 }
  ])
})

it('holds a separate discussion until the child confirms or refuses it', () => {
  const claim = {
    kind: 'claim',
    item: first,
    epoch: first.epoch,
    floor: 0,
    forking: true,
    operation: 'child'
  } as const
  const held = changeQuestions([first, other], claim)
  expect(held[0]).toMatchObject({ forking: true, operation: 'child' })
  expect(() => changeQuestions(held, claim)).toThrow('Draft changed')
  const receipt = { item: held[0], operation: 'child' }
  expect(changeQuestions(held, { kind: 'accepted', ...receipt })).toEqual([other])
  const returned = changeQuestions(held, { kind: 'release', ...receipt })
  expect(returned).toEqual([{ ...first, revision: 3 }, other])
  const retried = changeQuestions(returned, {
    ...claim,
    item: returned[0],
    operation: 'source',
    forking: false
  })
  expect(retried[0]).toEqual({ ...first, revision: 4, operation: 'source' })
  expect(() => changeQuestions(retried, { kind: 'accepted', ...receipt })).toThrow('Draft changed')
})

it('deletes only the chat revisions shown in the confirmation', () => {
  const changed = { ...other, revision: 2, text: 'Updated during confirmation' }
  const added = { ...other, id: 'later', source: 12 }
  expect(
    changeQuestions([first, changed, added], { kind: 'deleteChat', reviewed: [first, other] })
  ).toEqual([changed, added])
})

it('rejects whitespace and commands even when edited from a normal question', () => {
  for (const text of ['   ', '  /clear']) {
    expect(() => changeQuestions([first], { kind: 'edit', item: first, text })).toThrow(
      'Cannot edit'
    )
    expect(() => changeQuestions([], { kind: 'append', item: { ...first, text } })).toThrow(
      'Invalid draft'
    )
  }
})
