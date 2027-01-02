import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultSessionTitle } from '#shared/ai-vault/contracts/ai-vault-session-title'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { LAYOUT_APPLY_METHODS } from '../../rpc/methods/workspace-layout/workspace-layout'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'

afterEach(() => vi.restoreAllMocks())

const title = (sessionId: string): AiVaultSessionTitle => ({
  agent: 'claude',
  sessionId,
  title: `Session ${sessionId}`
})

/** One terminal tab whose session title the host window and a paired desktop both write. */
async function sharedTab() {
  const { runtime, store, terminals, showInWindow } = await setupTerminals(1)
  const tabId = terminals[0]!.tabId!
  const hasWindow = vi.spyOn(getRuntimeDesktopSurface(), 'hasWindow').mockReturnValue(false)
  const [layoutApply] = LAYOUT_APPLY_METHODS
  const rename =
    (from: { windowKey: string } | { pairedDeviceId: string }) =>
    async (next: AiVaultSessionTitle | null) => {
      await layoutApply.handler(
        {
          panes: [],
          command: {
            type: 'renameTab',
            workspace: WORKTREE_ID,
            tabId,
            kind: 'aiVault',
            title: next
          }
        },
        { runtime, ...from }
      )
      return store.getWorkspaceSession().unifiedTabs?.[WORKTREE_ID]?.[0]?.aiVaultTitle ?? null
    }
  return {
    openWindow: async () => {
      await showInWindow(tabId)
      hasWindow.mockReturnValue(true)
    },
    closeWindow: () => hasWindow.mockReturnValue(false),
    crashRenderer: () =>
      runtime.parts.graph.graphLifecycle.markGraphReloadFailed(1, 'renderer-process-gone'),
    fromWindow: rename({ windowKey: 'main' }),
    fromPaired: rename({ pairedDeviceId: 'desktop-2' })
  }
}

it("keeps the host window's session title when a paired desktop resolves another session", async () => {
  const { openWindow, closeWindow, crashRenderer, fromWindow, fromPaired } = await sharedTab()
  // Without a host window, the paired desktop is the one that names the tab.
  expect(await fromPaired(title('B'))).toEqual(title('B'))
  await openWindow()
  expect(await fromWindow(title('A'))).toEqual(title('A'))
  expect(await fromPaired(null)).toEqual(title('A'))
  expect(await fromPaired(title('B'))).toEqual(title('A'))
  closeWindow()
  expect(await fromPaired(title('B'))).toEqual(title('B'))
  await openWindow()
  expect(await fromPaired(null)).toEqual(title('B'))
  // The window outlives its renderer, but nothing in it resolves titles any more.
  crashRenderer()
  expect(await fromPaired(title('C'))).toEqual(title('C'))
})
