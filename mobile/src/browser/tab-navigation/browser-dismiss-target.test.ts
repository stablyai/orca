// Done must never switch to the browser tab itself or to a tab that has since closed,
// which would strand the person on the page they asked to leave.
import { expect, it } from 'vitest'
import { browserDismissTarget } from './browser-dismiss-target'

const tabs = [{ id: 'chat' }, { id: 'browser' }, { id: 'terminal' }]

it('returns to the tab last shown before the browser', () => {
  expect(browserDismissTarget(tabs, 'browser', 'terminal')?.id).toBe('terminal')
})

it('falls back to the nearest neighbour when that tab is gone', () => {
  expect(browserDismissTarget(tabs, 'browser', 'closed')?.id).toBe('chat')
  expect(browserDismissTarget(tabs.slice(1), 'browser', null)?.id).toBe('terminal')
})

it('offers nowhere to go when the browser is the only tab', () => {
  expect(browserDismissTarget([{ id: 'browser' }], 'browser', 'browser')).toBeNull()
  expect(browserDismissTarget(tabs, 'missing', 'chat')).toBeNull()
})
