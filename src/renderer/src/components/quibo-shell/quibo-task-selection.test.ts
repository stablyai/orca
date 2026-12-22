import { describe, expect, it } from 'vitest'
import { resolveTaskSelection } from './quibo-task-selection'

const items = [{ id: 'notion-1' }, { id: 'notion-2' }, { id: 'engine:7' }]

describe('resolveTaskSelection', () => {
  it.each(['notion-2', 'engine:7'])('keeps a picked %s while Notion is the source', (id) => {
    const selection = { id, picked: true }
    expect(resolveTaskSelection(items, selection, true)).toBe(selection)
  })

  it('moves a defaulted engine ticket to Notion once Notion tasks load', () => {
    const early = resolveTaskSelection([{ id: 'engine:7' }], { id: null, picked: false }, false)
    expect(early).toEqual({ id: 'engine:7', picked: false })
    expect(resolveTaskSelection(items, early, true)).toEqual({ id: 'notion-1', picked: false })
  })

  it('falls back to the first item when the pick leaves the list, and settles when empty', () => {
    expect(resolveTaskSelection(items, { id: 'gone', picked: true }, true)).toEqual({
      id: 'notion-1',
      picked: false
    })
    const none = { id: null, picked: false }
    expect(resolveTaskSelection([], none, false)).toBe(none)
  })
})
