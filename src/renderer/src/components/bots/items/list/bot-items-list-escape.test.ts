import { expect, it, vi } from 'vitest'
import { handleBotItemsListEscape } from './bot-items-list-escape'

const escape = (defaultPrevented = false) => ({ key: 'Escape', defaultPrevented })

it('clears checked rows and the last viewed mark on a plain Escape', () => {
  const selected = vi.fn()
  const lastViewed = vi.fn()
  handleBotItemsListEscape(escape(), false, { selected, lastViewed })
  expect(selected).toHaveBeenCalledTimes(1)
  expect(lastViewed).toHaveBeenCalledTimes(1)
})

it('keeps the last viewed mark while Escape closes an open search', () => {
  const selected = vi.fn()
  const lastViewed = vi.fn()
  handleBotItemsListEscape(escape(), true, { selected, lastViewed })
  expect(selected).toHaveBeenCalledTimes(1)
  expect(lastViewed).not.toHaveBeenCalled()
})

it('ignores other keys and Escape another handler already took', () => {
  const selected = vi.fn()
  const lastViewed = vi.fn()
  handleBotItemsListEscape({ key: 'Enter', defaultPrevented: false }, false, {
    selected,
    lastViewed
  })
  handleBotItemsListEscape(escape(true), false, { selected, lastViewed })
  expect(selected).not.toHaveBeenCalled()
  expect(lastViewed).not.toHaveBeenCalled()
})
