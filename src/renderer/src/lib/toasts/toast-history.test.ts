import { expect, it } from 'vitest'
import { recordToasts, useToastHistory } from './toast-history'

it('keeps earlier history when a live download passes through loading', () => {
  for (let id = 1; id <= 49; id++) {
    recordToasts([{ id, title: String(id) }])
  }
  const id = 'download'
  recordToasts([{ id, type: 'success', title: 'Saved on server' }])
  recordToasts([{ id, type: 'loading', title: 'Copying' }])
  expect(useToastHistory.getState()[0].title).toBe('Saved on server')

  recordToasts([{ id, type: 'success', title: 'Saved locally' }])
  const titles = useToastHistory.getState().map((entry) => entry.title)
  expect(titles.slice(0, 2)).toEqual(['Saved locally', '49'])
  expect(titles.at(-1)).toBe('1')
})
