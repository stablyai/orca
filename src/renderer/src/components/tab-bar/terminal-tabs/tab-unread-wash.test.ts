import { expect, it } from 'vitest'
import { tabUnreadWashClassName } from './tab-unread-wash'

it('an unread tab in a grid cell takes the cell header green', () => {
  expect(tabUnreadWashClassName(true)).toContain('bg-grid-view-unread/15')
  expect(tabUnreadWashClassName(true)).toContain('ring-grid-view-unread')
})

it('outside a grid cell an unread tab keeps the usual wash exactly', () => {
  expect(tabUnreadWashClassName(false)).toBe('bg-annotation-highlight/10')
})
