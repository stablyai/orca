import { describe, expect, it } from 'vitest'
import { isPlainRecord } from '#shared/validation/plain-record'
import { BrowserError } from '../../../browser/browser-error'
import { AgentOwnTabs } from './agent-own-tabs'
import { runInAgentTab } from './agent-tab-call'

/** One workspace's open tabs, and which one a command without a page reaches. */
function workspace(open: string[], userTab: string) {
  const tabs = new AgentOwnTabs()
  const state = { open, userTab }
  const show = async ({ page }: { page: string }) => {
    if (!state.open.includes(page)) {
      throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
    }
    return { browserPageId: page }
  }
  const send = (agent: string, method: string, params: Record<string, unknown> = {}) =>
    runInAgentTab(tabs, {
      method,
      agent,
      params: { worktree: 'id:w', ...params },
      invoke: async (sent) => {
        const page =
          isPlainRecord(sent) && typeof sent.page === 'string' ? sent.page : state.userTab
        return method === 'browser.tabCreate' ? { browserPageId: params.url } : show({ page })
      },
      showTab: show,
      currentTab: () => show({ page: state.userTab }),
      workspaceIdOf: async () => 'w'
    })
  return { state, send }
}

// An agent that drifts here types, posts or navigates in the user's own signed-in page.
describe('an agent stays off tabs the user opens', () => {
  it('keeps each agent on the tab it opened or first used', async () => {
    const { state, send } = workspace(['own', 'user-1', 'user-2'], 'user-1')
    await send('a', 'browser.tabCreate', { url: 'own' })
    expect(await send('b', 'browser.type')).toEqual({ browserPageId: 'user-1' })
    state.userTab = 'user-2'
    await send('a', 'browser.snapshot', { page: 'user-2' })
    expect(await send('a', 'browser.type')).toEqual({ browserPageId: 'own' })
    expect(await send('b', 'browser.type')).toEqual({ browserPageId: 'user-1' })
  })

  it('refuses commands after its tab closes until it picks another', async () => {
    const { state, send } = workspace(['own', 'user-1'], 'user-1')
    await send('a', 'browser.tabCreate', { url: 'own' })
    state.open = ['user-1']
    await expect(send('a', 'browser.type')).rejects.toThrow('page own) was closed')
    await expect(send('a', 'browser.tabClose')).rejects.toThrow('page own) was closed')
    await send('a', 'browser.snapshot', { page: 'user-1' })
    expect(await send('a', 'browser.type')).toEqual({ browserPageId: 'user-1' })
  })
})
