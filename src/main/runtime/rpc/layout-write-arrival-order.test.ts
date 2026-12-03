// A window's create and close of one terminal tab, sent back to back as a fast close of a just-seeded
// tab sends them: main applies them in that order even though terminal methods load on first use.
import { describe, expect, it, vi } from 'vitest'
import {
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../terminal/layout/main-owned-workspace-runtime-fixture'
import { RpcDispatcher } from './dispatcher'
import { defineLayoutWriteMethod } from './layout-write-method'
import { DEFAULT_RPC_DISPATCH_CONFIG } from './methods/eager-rpc-method-registry'

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const TAB = 'tab-seeded'
const LEAF = '33333333-3333-4333-8333-333333333333'
const DESKTOP = { caller: { kind: 'desktop' as const } }

describe('layout writes in arrival order', () => {
  it('a close sent after a create applies after it while the create’s methods still load', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      ...DEFAULT_RPC_DISPATCH_CONFIG
    })
    const create = {
      type: 'createTerminalTab' as const,
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    }

    // The window's new tab, which main writes and starts; terminal methods are not loaded yet.
    const created = dispatcher.dispatch(
      {
        id: 'create',
        authToken: 'local',
        method: 'terminal.create',
        params: {
          worktree: `id:${WORKTREE_ID}`,
          windowTab: true,
          tabId: TAB,
          leafId: LEAF,
          windowTabCreate: create
        }
      },
      DESKTOP
    )
    const closed = dispatcher.dispatch(
      {
        id: 'close',
        authToken: 'local',
        method: 'layout.apply',
        params: {
          command: { type: 'closeTabs', workspace: WORKTREE_ID, tabIds: [TAB], recordClose: 'user' }
        }
      },
      DESKTOP
    )

    const createReply = await created
    const closeReply = await closed
    // Applied first, so main wrote the tab rather than refusing a create it had recorded closed.
    expect(createReply.ok && createReply.result).not.toMatchObject({ refused: 'tab_closed' })
    expect(closeReply.ok && closeReply.result).toMatchObject({
      ok: true,
      result: { closed: [TAB] }
    })
    // What a relaunch reads: no tab, and the close recorded.
    const session = fixture.session()
    expect(session.tabsByWorktree[WORKTREE_ID]?.some((tab) => tab.id === TAB)).toBe(false)
    expect(session.closedTerminalTabTombstonesByTabId?.[TAB]?.worktreeId).toBe(WORKTREE_ID)
  })

  it('a browser write main routes out does not hold the write its route waits for', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const routedCreate = defineLayoutWriteMethod({
      name: 'browser.testRoutedCreate',
      permission: 'workspace',
      params: null,
      handler: async () => ({ routed: false })
    })
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: [...DEFAULT_RPC_DISPATCH_CONFIG.methods, routedCreate],
      lazyGroups: DEFAULT_RPC_DISPATCH_CONFIG.lazyGroups
    })
    // As the desktop browser bridge: the desktop that serves the command writes layout to answer it.
    fixture.runtime.routeClientHostedBrowserRpc = async (method) => {
      if (method !== 'browser.testRoutedCreate') {
        return { handled: false }
      }
      const nested = await dispatcher.dispatch(
        {
          id: 'nested',
          authToken: 'local',
          method: 'layout.apply',
          params: {
            command: {
              type: 'renameTab',
              workspace: WORKTREE_ID,
              tabId: 'tab-1',
              kind: 'custom',
              title: 'routed'
            }
          }
        },
        DESKTOP
      )
      return { handled: true, result: { routed: nested.ok } }
    }

    const reply = await dispatcher.dispatch(
      { id: 'routed', authToken: 'local', method: 'browser.testRoutedCreate' },
      DESKTOP
    )

    expect(reply.ok && reply.result).toMatchObject({ routed: true })
  }, 5_000)
})
