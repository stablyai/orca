import { describe, expect, it } from 'vitest'
import { isPlainRecord } from '#shared/validation/plain-record'
import { BrowserError } from '../../../browser/browser-error'
import { AgentOwnTabs } from './agent-own-tabs'
import { runInAgentTab } from './agent-tab-call'

/** Open tabs by workspace, and the one in each that a command without a page reaches. */
function browser(
  open: Record<string, string>,
  userTabs: Record<string, string>,
  openers: Record<string, string> = {}
) {
  const tabs = new AgentOwnTabs()
  const state = { open, userTabs, failWith: noError, slowLookup: noWait }
  const show = async ({ page }: { page: string }) => {
    if (!state.open[page]) {
      throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
    }
    return { browserPageId: page, worktreeId: state.open[page], openerBrowserPageId: openers[page] }
  }
  // Another agent's tab is the workspace's active one.
  const list = (worktree: string) => ({
    tabs: Object.keys(state.open)
      .filter((page) => state.open[page] === worktree)
      .map((page) => ({
        browserPageId: page,
        active: page === 'own',
        ...(page === state.userTabs[worktree] ? { userCurrent: true } : {})
      }))
  })
  const send = (agent: string, method: string, params: Record<string, unknown>) =>
    runInAgentTab(tabs, {
      method,
      agent,
      params,
      invoke: async (sent) => {
        const target = isPlainRecord(sent) ? sent : {}
        if (method === 'browser.tabList') {
          return list(String(target.worktree))
        }
        const userTab = state.userTabs[String(target.worktree)]
        const page = method === 'browser.tabCreate' ? target.url : (target.page ?? userTab)
        const { browserPageId } = await show({ page: String(page) })
        if (state.failWith) {
          throw state.failWith
        }
        return method === 'browser.snapshot' ? { browserPageId, snapshot: '' } : { browserPageId }
      },
      showTab: async (target) => {
        if (state.slowLookup?.page === target.page) {
          await state.slowLookup.until
        }
        return show(target)
      },
      listTabs: async ({ worktree }) => list(worktree),
      workspaceIdOf: async (selector) => selector
    })
  return { state, send }
}

const noError: Error | null = null
const noWait: { page: string; until: Promise<void> } | null = null
const on = (browserPageId: string) => ({ browserPageId })

// An agent that drifts here types, posts or navigates in the user's own signed-in page.
describe('an agent stays off tabs the user opens', () => {
  it('keeps each agent on the tab it opened or first used', async () => {
    const { state, send } = browser({ own: 'w', 'user-1': 'w', 'user-2': 'w' }, { w: 'user-1' })
    await send('a', 'browser.tabCreate', { url: 'own', worktree: 'w' })
    // The first command fails after acting: the agent has still worked there.
    state.failWith = new Error('browser_file_chooser_opened')
    await expect(send('b', 'browser.click', { worktree: 'w' })).rejects.toThrow('file_chooser')
    state.failWith = null
    state.userTabs.w = 'user-2'
    await send('a', 'browser.eval', { page: 'user-2' })
    expect(await send('a', 'browser.type', { worktree: 'w' })).toEqual(on('own'))
    expect(await send('b', 'browser.type', { worktree: 'w' })).toEqual(on('user-1'))
  })

  it('keeps a tab in every workspace the agent works in', async () => {
    const { send } = browser(
      { own: 'w1', second: 'w2', third: 'w3', 'user-2': 'w2', 'user-3': 'w3' },
      { w2: 'user-2', w3: 'user-3' }
    )
    await send('a', 'browser.tabSwitch', { page: 'second' })
    await send('a', 'browser.tabCreate', { url: 'own', worktree: 'w1' })
    await send('a', 'browser.eval', { page: 'third' })
    expect(await send('a', 'browser.type', { worktree: 'w1' })).toEqual(on('own'))
    expect(await send('a', 'browser.type', { worktree: 'w2' })).toEqual(on('second'))
    expect(await send('a', 'browser.type', { worktree: 'w3' })).toEqual(on('third'))
  })

  it('keeps the later of two overlapping switches', async () => {
    const { state, send } = browser({ first: 'w', later: 'w' }, { w: 'first' })
    let release = (): void => {}
    state.slowLookup = { page: 'first', until: new Promise<void>((done) => (release = done)) }
    const earlier = send('a', 'browser.tabSwitch', { page: 'first' })
    await send('a', 'browser.tabSwitch', { page: 'later' })
    release()
    await earlier
    expect(await send('a', 'browser.type', { worktree: 'w' })).toEqual(on('later'))
  })

  it('lists the opener of a closed popup without moving the agent in another workspace', async () => {
    const { state, send } = browser(
      { own: 'w', user: 'w', checkout: 'w', popup: 'w', elsewhere: 'w2' },
      { w: 'user' },
      { popup: 'checkout' }
    )
    const list = () => send('a', 'browser.tabList', { worktree: 'w' })
    await send('a', 'browser.eval', { page: 'elsewhere' })
    await send('a', 'browser.eval', { page: 'popup' })
    expect(await list()).toEqual({
      tabs: expect.arrayContaining([{ browserPageId: 'popup', active: true }])
    })
    delete state.open.popup
    const closed = {
      tabs: [
        { browserPageId: 'own', active: false },
        { browserPageId: 'user', active: false, userCurrent: true },
        { browserPageId: 'checkout', active: true }
      ]
    }
    expect(await list()).toEqual(closed)
    expect(await list()).toEqual(closed)
    expect(await send('a', 'browser.type', {})).toEqual(on('elsewhere'))
  })

  it('refuses commands after its tab closes until it picks another', async () => {
    const { state, send } = browser({ own: 'w', 'user-1': 'w' }, { w: 'user-1' })
    await send('a', 'browser.tabCreate', { url: 'own', worktree: 'w' })
    state.open = { 'user-1': 'w' }
    await expect(send('a', 'browser.type', { worktree: 'w' })).rejects.toThrow('own) was closed')
    await expect(send('a', 'browser.tabClose', { worktree: 'w' })).rejects.toThrow('was closed')
    await send('a', 'browser.tabSwitch', { page: 'user-1' })
    expect(await send('a', 'browser.type', { worktree: 'w' })).toEqual(on('user-1'))
  })

  it('refuses element refs from another tab on the tab Orca fills in', async () => {
    const { send } = browser({ own: 'w', 'user-1': 'w' }, { w: 'user-1' })
    await send('a', 'browser.tabCreate', { url: 'own', worktree: 'w' })
    await send('a', 'browser.snapshot', { page: 'user-1' })
    const click = { element: '@e1', worktree: 'w' }
    await expect(send('a', 'browser.click', click)).rejects.toThrow('page user-1, not your own tab')
    const raw = { command: 'click e1', worktree: 'w' }
    await expect(send('a', 'browser.exec', raw)).rejects.toThrow('page user-1, not your own tab')
    await send('a', 'browser.snapshot', { worktree: 'w' })
    expect(await send('a', 'browser.click', click)).toEqual(on('own'))
  })
})
