import { describe, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../terminal/layout/bind-first-pane.test-fixture'
import { getLeafWorktreeStatus } from '../workspaces/process-listing/runtime-worktree-status-projection'

function installDesktopSurface(): void {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
}

describe('syncWindowGraph paneTitle vs main tracked OSC title precedence', () => {
  it('keeps main tracked idle OSC title when a structural syncWindowGraph relays a stale working paneTitle', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    installDesktopSurface()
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
        mountedLeaves: [
          {
            tabId,
            leafId,
            paneRuntimeId: 1,
            paneTitle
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
    registerBoundPty(runtime, ptyId, WORKTREE_ID, null, { tabId, leafId, terminalHandle: handle })
    try {
      await syncGraphWithPaneTitle(null, 1)

      runtime.onPtyData(ptyId, '\x1b]0;⠋ Claude Code\x07', now)
      runtime.onPtyData(ptyId, '\x1b]0;✳ Claude Code\x07', now + 10)

      // Structural sync carries renderer's older working paneTitle without a renderer-owned clear revision.
      await syncGraphWithPaneTitle('⠋ Claude Code', 2)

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

  it('lets a renderer-owned syncRuntimeGraph clear outrank a stale OSC title while preserving later OSC updates', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    installDesktopSurface()
    const tabId = '33333333-3333-4333-8333-333333333333'
    const leafId = '44444444-4444-4444-8444-444444444444'
    const handle = 'term_renderer_owned_clear'
    const ptyId = 'pty-renderer-owned-clear'
    const rowId = `${tabId}::${leafId}`

    const syncGraph = (
      paneTitle: string | null,
      snapshotVersion: number,
      paneTitleAuthoritativeRevision?: number
    ) =>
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
            ...(paneTitleAuthoritativeRevision !== undefined
              ? { paneTitleAuthoritativeRevision }
              : {}),
            title: paneTitle ?? 'Terminal 1'
          }
        ],
        mountedLeaves: [
          {
            tabId,
            leafId,
            paneRuntimeId: 1,
            paneTitle,
            ...(paneTitleAuthoritativeRevision !== undefined
              ? { paneTitleAuthoritativeRevision }
              : {})
          }
        ],
        mobileSessionTabs: [
          {
            worktree: WORKTREE_ID,
            publicationEpoch: 'renderer-clear',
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

    const readLeaf = () => runtime.leafRecord(tabId, leafId)

    vi.useFakeTimers()
    const now = 1_700_000_000_000
    vi.setSystemTime(now)
    runtime.attachWindow(1)
    registerBoundPty(runtime, ptyId, WORKTREE_ID, null, { tabId, leafId, terminalHandle: handle })
    try {
      await syncGraph(null, 1)

      // Main observes a working OSC title that gets stuck (e.g. Ctrl+C interrupt or shell exit).
      runtime.onPtyData(ptyId, '\x1b]0;⠋ Claude Code\x07', now)
      expect(await runtime.getAgentStatusForHandle(handle)).toBe('working')

      // Renderer-owned clear (syncRuntimeGraph: true) bumps paneTitleAuthoritativeRevision and must win.
      await syncGraph('Terminal 1', 2, 1)
      expect(await runtime.getAgentStatusForHandle(handle)).toBeNull()
      const clearedLeaf = readLeaf()
      expect(clearedLeaf?.paneTitle).toBe('Terminal 1')
      expect(clearedLeaf ? getLeafWorktreeStatus(clearedLeaf, 'Terminal 1') : null).not.toBe(
        'working'
      )

      const mobileAfterClear = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      const projectedAfterClear = mobileAfterClear.tabs.find((entry) => entry.id === rowId)
      expect(projectedAfterClear?.type).toBe('terminal')
      if (projectedAfterClear?.type === 'terminal') {
        // Cleared plain-shell tab resolves to its workspace folder name instead of the stale agent title.
        expect(projectedAfterClear.title).toBe('workspace')
        expect(projectedAfterClear.agentStatus?.state).not.toBe('working')
      }

      // A follow-up structural sync carrying the same revision preserves the clear.
      await syncGraph('Terminal 1', 3, 1)
      expect(await runtime.getAgentStatusForHandle(handle)).toBeNull()

      // A newer OSC working title outranks the earlier clear even if a structural sync still carries the old revision.
      runtime.onPtyData(ptyId, '\x1b]0;⠙ Claude Code\x07', now + 50)
      await syncGraph('Terminal 1', 4, 1)
      expect(await runtime.getAgentStatusForHandle(handle)).toBe('working')
      const mobileAfterNewerOsc = await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      const projectedAfterNewerOsc = mobileAfterNewerOsc.tabs.find((entry) => entry.id === rowId)
      expect(projectedAfterNewerOsc?.type).toBe('terminal')
      if (projectedAfterNewerOsc?.type === 'terminal') {
        expect(projectedAfterNewerOsc.agentStatus?.state).toBe('working')
      }

      // A second renderer-owned clear back to the same neutral title string bumps revision and wins again.
      await syncGraph('Terminal 1', 5, 2)
      expect(await runtime.getAgentStatusForHandle(handle)).toBeNull()
    } finally {
      await runtime.onPtyExit(ptyId, 0)
      setRuntimeDesktopSurface(null)
      vi.useRealTimers()
    }
  })

  it('keeps split-tab leaf paneTitle intact for getAdoptedPtyTitle even when main has tracked an OSC title', async () => {
    const { runtime } = setupLayoutOwnerRuntime()
    installDesktopSurface()
    const tabId = '55555555-5555-4555-8555-555555555555'
    const leftLeafId = '66666666-6666-4666-8666-666666666666'
    const rightLeafId = '77777777-7777-4777-8777-777777777777'
    const leftPtyId = 'pty-split-left'
    const rightPtyId = 'pty-split-right'

    const syncSplitGraph = () =>
      runtime.syncWindowGraph(1, {
        tabs: [
          {
            tabId,
            worktreeId: WORKTREE_ID,
            title: 'Left Pane Tab Title',
            activeLeafId: leftLeafId,
            layout: {
              type: 'split',
              direction: 'horizontal',
              first: { type: 'leaf', leafId: leftLeafId },
              second: { type: 'leaf', leafId: rightLeafId }
            }
          }
        ],
        leaves: [
          {
            tabId,
            worktreeId: WORKTREE_ID,
            leafId: leftLeafId,
            paneRuntimeId: 1,
            ptyId: leftPtyId,
            paneTitle: 'Left Pane Title',
            title: 'Left Pane Tab Title'
          },
          {
            tabId,
            worktreeId: WORKTREE_ID,
            leafId: rightLeafId,
            paneRuntimeId: 2,
            ptyId: rightPtyId,
            paneTitle: 'Right Pane Own Title',
            title: 'Left Pane Tab Title'
          }
        ],
        mountedLeaves: [
          {
            tabId,
            leafId: leftLeafId,
            paneRuntimeId: 1,
            paneTitle: 'Left Pane Title'
          },
          {
            tabId,
            leafId: rightLeafId,
            paneRuntimeId: 2,
            paneTitle: 'Right Pane Own Title'
          }
        ]
      })

    vi.useFakeTimers()
    const now = 1_700_000_000_000
    vi.setSystemTime(now)
    runtime.attachWindow(1)
    registerBoundPty(runtime, leftPtyId, WORKTREE_ID, null, {
      tabId,
      leafId: leftLeafId,
      terminalHandle: 'term_split_left'
    })
    registerBoundPty(runtime, rightPtyId, WORKTREE_ID, null, {
      tabId,
      leafId: rightLeafId,
      terminalHandle: 'term_split_right'
    })
    try {
      await syncSplitGraph()

      // Main records an OSC title on the right split pane, then another structural graph sync runs.
      runtime.onPtyData(rightPtyId, '\x1b]0;✳ Claude Code\x07', now)
      await syncSplitGraph()

      expect(runtime.adoptedTitleForPty(rightPtyId)).toBe('Right Pane Own Title')
    } finally {
      await runtime.onPtyExit(leftPtyId, 0)
      await runtime.onPtyExit(rightPtyId, 0)
      setRuntimeDesktopSurface(null)
      vi.useRealTimers()
    }
  })
})
