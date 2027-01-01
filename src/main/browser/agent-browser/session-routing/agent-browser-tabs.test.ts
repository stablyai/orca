import { expect, it } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { AgentBrowserTabs } from './agent-browser-tabs'

const CLI = { kind: 'local-cli' } as const

/** What a tab switch did, as the routing, activity marker and popup watcher saw it. */
function harness() {
  const did: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabSwitch reads only these host members.
  const host = {
    browserManager: {
      getWorktreeIdForTab: () => 'w1',
      control: {
        beginAgentCommand: (pageId: string) => {
          did.push(`agentCommand ${pageId}`)
          return { agent: true, run: async (execute: () => Promise<unknown>) => execute(), end: () => {} }
        }
      }
    },
    pages: {
      getRegisteredTabs: () => new Map([['page-1', 100], ['page-2', 200]]),
      getWebContents: () => ({}),
      resolveTabIdSafe: (webContentsId: number) => (webContentsId === 100 ? 'page-1' : 'page-2')
    },
    routing: {
      pointAgentAt: (pageId: string) => void did.push(`pointAgentAt ${pageId}`),
      selectForPerson: (pageId: string) => void did.push(`selectForPerson ${pageId}`)
    },
    commands: {
      enqueueTargetedCommand: (
        _worktreeId: string | undefined,
        _pageId: string | undefined,
        run: () => Promise<unknown>
      ) => run()
    },
    watchPopupClose: () => {},
    tabsChanged: () => {}
  } as unknown as ConstructorParameters<typeof AgentBrowserTabs>[0]
  return { tabs: new AgentBrowserTabs(host), did }
}

it('points the agent at the tab its CLI switches to', async () => {
  const { tabs, did } = harness()
  const result = await runWithActiveRpcCaller(CLI, () => tabs.tabSwitch(1, 'w1', 'page-2'))
  expect(result).toEqual({ switched: 1, browserPageId: 'page-2' })
  expect(did).toEqual(['pointAgentAt page-2', 'agentCommand page-2'])
})

it('switches for the person, never marking the tab, when a plugin asks', async () => {
  const { tabs, did } = harness()
  const result = await runWithActiveRpcCaller(
    CLI,
    () => tabs.tabSwitch(1, 'w1', 'page-2'),
    undefined,
    undefined,
    false,
    undefined,
    true
  )
  expect(result).toEqual({ switched: 1, browserPageId: 'page-2' })
  expect(did).toEqual(['selectForPerson page-2'])
})
