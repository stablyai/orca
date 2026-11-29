import { describe, expect, it } from 'vitest'
import { ClosedTabReopenStack, type ClosedTabRecord } from './closed-tab-reopen-stack'

const terminal = (id: string, startupCwd: string): ClosedTabRecord => ({
  closedTabId: id,
  kind: 'terminal',
  startupCwd
})
const ownBrowser = (id: string, clientView: string): ClosedTabRecord => ({
  closedTabId: id,
  kind: 'browser',
  url: 'https://example.test/',
  browserTabId: id,
  clientView
})

describe('ClosedTabReopenStack', () => {
  it('gives a desktop’s own tab only to that desktop, keeps newest-first, and follows renames and removal', () => {
    const stack = new ClosedTabReopenStack()
    stack.push('wt-a', terminal('t1', '/repo/a/src'))
    stack.push('wt-a', ownBrowser('b1', 'desktop-1'))

    // Another client skips the desktop's tab and takes the older terminal; the tab stays.
    expect(stack.popFor('wt-a', 'phone')?.record.closedTabId).toBe('t1')
    expect(stack.popFor('wt-a', 'phone')).toBeUndefined()
    expect(stack.popFor('wt-a', 'desktop-1')?.record.closedTabId).toBe('b1')
    expect(stack.popFor('wt-a', 'desktop-1')).toBeUndefined()

    stack.push('wt-a', terminal('t2', '/repo/a/src'))
    stack.push('wt-a', terminal('t3', '/elsewhere'))
    stack.rename('wt-a', 'wt-b', (path) => path.replace(/^\/repo\/a(?=\/|$)/, '/repo/b'))
    expect(stack.popFor('wt-a', undefined)).toBeUndefined()
    expect(stack.popFor('wt-b', undefined)?.record).toEqual(terminal('t3', '/elsewhere'))
    expect(stack.popFor('wt-b', undefined)?.record).toEqual(terminal('t2', '/repo/b/src'))

    stack.push('wt-b', terminal('t4', '/repo/b'))
    stack.drop('wt-b')
    expect(stack.popFor('wt-b', undefined)).toBeUndefined()
  })
})
