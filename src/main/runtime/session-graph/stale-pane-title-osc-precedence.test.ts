import { expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'

it('keeps main tracked idle OSC title when a structural syncWindowGraph relays a stale working paneTitle', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const tabId = '11111111-1111-4111-8111-111111111111'
  const leafId = '22222222-2222-4222-8222-222222222222'
  const handle = 'term_stale_pane_title_race'
  const ptyId = 'pty-stale-pane-title-race'
  const rowId = `${tabId}::${leafId}`

  const syncGraphWithPaneTitle = (paneTitle: string | null, snapshotVersion: number) =>
    runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId,
          worktreeId: WORKTREE_ID,
          title: paneTitle ?? 'Terminal 1',
          activeLeafId: leafId,
          layout: { type: 'leaf', leafId }
        }
      ],
      leaves: [
        {
          tabId,
          worktreeId: WORKTREE_ID,
          leafId,
          paneRuntimeId: 1,
          ptyId,
          paneTitle,
          title: paneTitle ?? 'Terminal 1'
        }
      ],
      mobileSessionTabs: [
        {
          worktree: WORKTREE_ID,
          publicationEpoch: 'stale-title-race',
          snapshotVersion,
          activeGroupId: null,
          activeTabId: rowId,
          activeTabType: 'terminal',
          tabs: [
            {
              type: 'terminal',
              id: rowId,
              parentTabId: tabId,
              leafId,
              ptyId,
              title: paneTitle ?? 'Terminal 1',
              isActive: true
            }
          ]
        }
      ]
    })

  vi.useFakeTimers()
  const now = 1_700_000_000_000
  vi.setSystemTime(now)
  runtime.attachWindow(1)
  runtime.registerPty(ptyId, WORKTREE_ID, null, { tabId, leafId, terminalHandle: handle })
  try {
    // 1. Initial structural graph sync before any OSC title arrives.
    await syncGraphWithPaneTitle(null, 1)

    // 2. Main observes working -> idle OSC titles on the PTY.
    runtime.onPtyData(ptyId, '\x1b]0;⠋ Claude Code\x07', now)
    runtime.onPtyData(ptyId, '\x1b]0;✳ Claude Code\x07', now + 10)

    // 3. A structural graph sync (e.g. focus/Stop-hook 16 ms coalesce) arrives carrying the renderer's older working paneTitle.
    await syncGraphWithPaneTitle('⠋ Claude Code', 2)

    // Main's newer tracked idle OSC title must still win everywhere (status queries and mobile session snapshots).
    expect(await runtime.getAgentStatusForHandle(handle)).toBe('idle')

    const mobile = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const projected = mobile.tabs.find((entry) => entry.id === rowId)
    expect(projected?.type).toBe('terminal')
    if (projected?.type === 'terminal') {
      expect(projected.title).toBe('✳ Claude Code')
      expect(projected.agentStatus?.state).not.toBe('working')
    }
  } finally {
    await runtime.onPtyExit(ptyId, 0)
    setRuntimeDesktopSurface(null)
    vi.useRealTimers()
  }
})
