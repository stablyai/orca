import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeMobileSessionTabsPublication } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../terminal/layout/bind-first-pane.test-fixture'
import { storeOf } from '../terminal/layout/profile-session-store.test-fixture'

const WORKTREE_B = 'repo-1::/workspace-b'
const WORKTREE_C = 'repo-1::/workspace-c'
const RENDERER_WS_1 = 'repo-1::/renderer-ws-1'
const RENDERER_WS_2 = 'repo-1::/renderer-ws-2'
const TAB_A = '11111111-1111-4111-8111-111111111111'
const LEAF_A = '22222222-2222-4222-8222-222222222222'
const TAB_B = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'
const TAB_C = '55555555-5555-4555-8555-555555555555'
const LEAF_C = '66666666-6666-4666-8666-666666666666'

function setupTwoWorkspaces() {
  const fixture = setupLayoutOwnerRuntime()
  const { runtime } = fixture
  registerBoundPty(runtime, 'pty-a', WORKTREE_A, null, { tabId: TAB_A, leafId: LEAF_A })
  registerBoundPty(runtime, 'pty-b', WORKTREE_B, null, { tabId: TAB_B, leafId: LEAF_B })
  registerBoundPty(runtime, 'pty-c', WORKTREE_C, null, { tabId: TAB_C, leafId: LEAF_C })
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession!('local')!
  store.setWorkspaceSession!(
    {
      ...session,
      tabGroups: {
        ...session.tabGroups,
        [WORKTREE_A]: [
          { id: 'group-a1', worktreeId: WORKTREE_A, activeTabId: TAB_A, tabOrder: [TAB_A] }
        ],
        [WORKTREE_B]: [
          { id: 'group-b1', worktreeId: WORKTREE_B, activeTabId: TAB_B, tabOrder: [TAB_B] }
        ],
        [WORKTREE_C]: [
          { id: 'group-c1', worktreeId: WORKTREE_C, activeTabId: TAB_C, tabOrder: [TAB_C] }
        ]
      }
    },
    'local'
  )
  return fixture
}

function makeRendererPublication(
  worktree: string,
  publicationEpoch: string,
  snapshotVersion: number,
  tabId: string,
  title: string
): RuntimeMobileSessionTabsPublication {
  return {
    worktree,
    publicationEpoch,
    snapshotVersion,
    activeGroupId: null,
    activeTabId: tabId,
    activeTabType: 'file',
    tabs: [
      {
        id: tabId,
        type: 'file',
        title,
        filePath: `/tmp/${tabId}.ts`,
        relativePath: `${tabId}.ts`,
        language: 'typescript',
        isDirty: false,
        isActive: true
      }
    ]
  }
}

function makeStatusRow(paneKey: string, state: 'working' | 'waiting', updatedAt: number) {
  return {
    paneKey,
    state,
    prompt: 'run tests',
    updatedAt,
    stateStartedAt: updatedAt,
    stateHistory: [],
    agentType: 'claude' as const
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'multi-window status merge and promotion (M1 F1/F2)',
  () => {
    it('merges secondary window agent status into phone frames and clears it when window 2 closes', async () => {
      const { runtime } = setupTwoWorkspaces()
      runtime.attachWindow(1)
      runtime.attachWindow(2)

      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10, paneTitle: 'Shell A' }]
      })
      await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20, paneTitle: 'Shell B' }]
      })

      expect(
        runtime.syncRendererAgentStatus(1, { type: 'snapshot', epoch: 'gen-1', seq: 1, rows: [] })
      ).toEqual({ accepted: true })

      // Window 2 publishes an active working status for pane B.
      const paneKeyB = `${TAB_B}:${LEAF_B}`
      expect(
        runtime.syncRendererAgentStatus(2, {
          type: 'snapshot',
          epoch: 'gen-2',
          seq: 1,
          rows: [
            {
              paneKey: paneKeyB,
              leafId: LEAF_B,
              rendererPtyId: 'pty-b',
              row: makeStatusRow(paneKeyB, 'working', 1_000)
            }
          ]
        })
      ).toEqual({ accepted: true })

      const phoneWithStatus = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
      const terminalTab = phoneWithStatus.tabs.find(
        (tab) => tab.type === 'terminal' && tab.leafId === LEAF_B
      )
      expect(terminalTab?.type === 'terminal' ? terminalTab.agentStatus : undefined).toMatchObject({
        state: 'working',
        agentType: 'claude'
      })

      // Window 2 closes: its status replica drops and phones stop seeing stale status from window 2.
      runtime.markGraphUnavailable(2)
      const phoneAfterClose = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
      const terminalAfterClose = phoneAfterClose.tabs.find(
        (tab) => tab.type === 'terminal' && tab.leafId === LEAF_B
      )
      expect(
        terminalAfterClose?.type === 'terminal' ? terminalAfterClose.agentStatus : undefined
      ).toBeUndefined()
    })

    it('merges secondary mobileSessionTabs and requests full resync of dead-window snapshots on promotion', async () => {
      const { runtime } = setupTwoWorkspaces()
      runtime.attachWindow(1)
      runtime.attachWindow(2)

      // Window 1 publishes renderer-owned workspace 1; window 2 publishes renderer-owned workspace 2.
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }],
        mobileSessionTabs: [
          makeRendererPublication(RENDERER_WS_1, 'gen-1', 1, 'ed-1', 'From Window 1')
        ]
      })
      await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
        mobileSessionTabs: [
          makeRendererPublication(RENDERER_WS_2, 'gen-2', 1, 'ed-2', 'From Window 2')
        ]
      })

      // Both renderer-owned workspaces coexist without window 2 retiring window 1's rows.
      expect(runtime.mobileSessionTabsByWorktree.get(RENDERER_WS_1)?.tabs[0]?.title).toBe(
        'From Window 1'
      )
      expect(runtime.mobileSessionTabsByWorktree.get(RENDERER_WS_2)?.tabs[0]?.title).toBe(
        'From Window 2'
      )

      // Window 2 seeds its status replica before promotion; promotion must keep it seeded for seq 2.
      const paneKeyB = `${TAB_B}:${LEAF_B}`
      expect(
        runtime.syncRendererAgentStatus(2, {
          type: 'snapshot',
          epoch: 'gen-2',
          seq: 1,
          rows: [
            {
              paneKey: paneKeyB,
              leafId: LEAF_B,
              rendererPtyId: 'pty-b',
              row: makeStatusRow(paneKeyB, 'working', 1_000)
            }
          ]
        })
      ).toEqual({ accepted: true })

      // Window 1 closes: window 2 is promoted, dead window 1's accepted baseline is cleared.
      runtime.markGraphUnavailable(1)
      expect(runtime.getStatus()).toMatchObject({ graphStatus: 'ready', authoritativeWindowId: 2 })

      // Promoted window 2's next status delta (seq 2) is accepted without forcing a snapshot reset.
      expect(
        runtime.syncRendererAgentStatus(2, {
          type: 'changes',
          epoch: 'gen-2',
          seq: 2,
          rows: [
            {
              paneKey: paneKeyB,
              leafId: LEAF_B,
              rendererPtyId: 'pty-b',
              row: makeStatusRow(paneKeyB, 'waiting', 2_000)
            }
          ]
        })
      ).toEqual({ accepted: true })

      // Promoted window 2 sends unchangedMobileSessionWorktrees for both workspaces:
      // main keeps window 2's own RENDERER_WS_2, but requests full resync for dead-window RENDERER_WS_1.
      const postPromotionReply = await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
        mobileSessionTabs: [],
        unchangedMobileSessionWorktrees: [RENDERER_WS_1, RENDERER_WS_2]
      })
      expect(postPromotionReply.mobileSessionResyncWorktrees).toEqual([RENDERER_WS_1])

      // Window 2 answers the resync with a full snapshot under gen-2; main accepts it cleanly.
      const resyncedReply = await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
        mobileSessionTabs: [
          makeRendererPublication(RENDERER_WS_1, 'gen-2', 2, 'ed-1b', 'Resynced By Window 2')
        ],
        unchangedMobileSessionWorktrees: [RENDERER_WS_2]
      })
      expect(resyncedReply.mobileSessionResyncWorktrees).toBeUndefined()
      expect(runtime.mobileSessionTabsByWorktree.get(RENDERER_WS_1)).toMatchObject({
        publicationEpoch: 'gen-2',
        tabs: [expect.objectContaining({ title: 'Resynced By Window 2' })]
      })
    })

    it('keeps phone status for a secondary window background workspace omitted from its latest sync until the window closes (F10)', async () => {
      const { runtime } = setupTwoWorkspaces()
      runtime.attachWindow(1)
      runtime.attachWindow(2)

      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }]
      })
      // Window 2 owns both WORKTREE_B and WORKTREE_C; start with WORKTREE_B mounted and WORKTREE_C in unchanged scope.
      await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
        unchangedMobileSessionWorktrees: [WORKTREE_C]
      })

      const paneKeyB = `${TAB_B}:${LEAF_B}`
      const paneKeyC = `${TAB_C}:${LEAF_C}`
      expect(
        runtime.syncRendererAgentStatus(2, {
          type: 'snapshot',
          epoch: 'gen-2',
          seq: 1,
          rows: [
            {
              paneKey: paneKeyB,
              leafId: LEAF_B,
              rendererPtyId: 'pty-b',
              row: makeStatusRow(paneKeyB, 'working', 1_000)
            },
            {
              paneKey: paneKeyC,
              leafId: LEAF_C,
              rendererPtyId: 'pty-c',
              row: makeStatusRow(paneKeyC, 'waiting', 1_000)
            }
          ]
        })
      ).toEqual({ accepted: true })

      // Window 2 switches to WORKTREE_C and sends a sync naming only WORKTREE_C (WORKTREE_B is backgrounded).
      await runtime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_C, leafId: LEAF_C, paneRuntimeId: 30 }],
        viewByWorkspace: { [WORKTREE_C]: { activeGroupId: 'group-c1' } }
      })

      const phoneB = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
      const tabB = phoneB.tabs.find((tab) => tab.type === 'terminal' && tab.leafId === LEAF_B)
      expect(tabB?.type === 'terminal' ? tabB.agentStatus : undefined).toMatchObject({
        state: 'working',
        agentType: 'claude'
      })
      const phoneC = await runtime.listMobileSessionTabs(`id:${WORKTREE_C}`)
      const tabC = phoneC.tabs.find((tab) => tab.type === 'terminal' && tab.leafId === LEAF_C)
      expect(tabC?.type === 'terminal' ? tabC.agentStatus : undefined).toMatchObject({
        state: 'waiting',
        agentType: 'claude'
      })

      // Only closing window 2 evicts WORKTREE_B's status.
      runtime.markGraphUnavailable(2)
      const phoneBAfterClose = await runtime.listMobileSessionTabs(`id:${WORKTREE_B}`)
      const tabBAfterClose = phoneBAfterClose.tabs.find(
        (tab) => tab.type === 'terminal' && tab.leafId === LEAF_B
      )
      expect(
        tabBAfterClose?.type === 'terminal' ? tabBAfterClose.agentStatus : undefined
      ).toBeUndefined()
    })

    it('skips headless graph rebuild while frozen for quit, then restores it if quit is aborted after the authoritative window closed', async () => {
      const { runtime } = setupTwoWorkspaces()
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: [{ tabId: TAB_A, leafId: LEAF_A, paneRuntimeId: 10 }],
        viewByWorkspace: { [WORKTREE_A]: { activeGroupId: 'group-a1' } }
      })

      runtime.windowOwnership.freezeForQuit()
      runtime.markGraphUnavailable(1)
      expect(runtime.canOpenRunTerminals()).toBe(false)
      expect(() => runtime.assertGraphReady()).toThrow('runtime_unavailable')

      // Aborting quit after the authoritative window closed must bring back the headless graph.
      runtime.windowOwnership.resumeAfterQuitAborted()
      expect(runtime.canOpenRunTerminals()).toBe(true)
      expect(() => runtime.assertGraphReady()).not.toThrow()
      const tabs = await runtime.listMobileSessionTabs(`id:${WORKTREE_A}`)
      expect(tabs.tabs.some((tab) => tab.type === 'terminal' && tab.leafId === LEAF_A)).toBe(true)

      // Aborting quit while an authoritative window is still live must keep it authoritative.
      const { runtime: liveRuntime } = setupTwoWorkspaces()
      await liveRuntime.syncWindowGraph(2, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: [{ tabId: TAB_B, leafId: LEAF_B, paneRuntimeId: 20 }],
        viewByWorkspace: { [WORKTREE_B]: { activeGroupId: 'group-b1' } }
      })
      liveRuntime.windowOwnership.freezeForQuit()
      liveRuntime.windowOwnership.resumeAfterQuitAborted()
      expect(liveRuntime.canOpenRunTerminals()).toBe(true)
      expect(() => liveRuntime.assertGraphReady()).not.toThrow()
      // Window 2 remains an accepted live publisher (not cleared by a headless rebuild).
      expect(
        liveRuntime.syncRendererAgentStatus(2, {
          type: 'snapshot',
          epoch: 'gen-2',
          seq: 1,
          rows: []
        })
      ).toEqual({ accepted: true })
    })
  }
)
