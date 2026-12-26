// Rapid split -> equalize -> close race: a late pane start must not synthesize an invalid `pty:` parentTabId
// into mobileSessionTabs, and projection/notify must skip and log any invalid terminal row instead of crashing main.
import { describe, expect, it, vi } from 'vitest'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import {
  LEAF_A,
  LEAF_B,
  PTY_B,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import type { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'

const SPLIT_LEAF = '33333333-3333-4333-8333-333333333333'
const LATE_PTY_ID = 'pty-split-late'

type RuntimeInternals = {
  store: { parts: { sessionSnapshots: { setWorkspaceSession: (next: unknown) => void } } }
  mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  toMobileSessionTabsResult: (
    snapshot: RuntimeMobileSessionTabsSnapshot
  ) => RuntimeMobileSessionTabsResult
  agentTerminalLaunches: {
    deliverFollowup: (
      terminal: { incarnationId?: string },
      launchOpts: unknown,
      adoptedStablePane: boolean
    ) => Promise<unknown>
  }
  applySplitWorkspaceCommand: (command: WindowLayoutCommand) => Promise<{ ok: boolean }>
  recordPtyWorktree: (
    ptyId: string,
    worktreeId: string,
    state?: { connected?: boolean; incarnationId?: string | null }
  ) => unknown
  windowNotifierFor: (worktreeId: string) => unknown
  ptysById: Map<string, { incarnationId?: string | null }>
  createRuntimeOwnedMobileSessionTerminal: (
    worktreeId: string,
    activate: boolean,
    afterTabId?: string,
    opts?: {
      createMutation?: { clientIdentity: string; id: string }
    }
  ) => Promise<unknown>
}

describe('late pane start racing rapid split/equalize/close', () => {
  it('does not kill a newer incarnation reusing the same PTY ID when closing a stale leaf', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal store/command hooks on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    const killed: string[] = []
    runtime.setPtyController({
      write: () => true,
      kill: (ptyId: string) => {
        killed.push(ptyId)
        return true
      },
      getForegroundProcess: async () => null
    })

    const current = fixture.session()
    internals.store.parts.sessionSnapshots.setWorkspaceSession({
      ...current,
      terminalPtyIncarnationsByPaneKey: {
        ...current.terminalPtyIncarnationsByPaneKey,
        [`${TAB_ID}:${LEAF_B}`]: 'old'
      }
    })
    internals.recordPtyWorktree(PTY_B, WORKTREE_ID, { connected: true, incarnationId: 'current' })

    await expect(
      internals.applySplitWorkspaceCommand({
        type: 'closePane',
        workspace: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: LEAF_B
      })
    ).resolves.toMatchObject({ ok: true })

    expect(killed).toEqual([])
  })

  it('does not kill a newer same-ID incarnation registered while a late start is finishing', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal store/command hooks on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    const killed: string[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.setPtyController({
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB_ID]!
        internals.store.parts.sessionSnapshots.setWorkspaceSession({
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [TAB_ID]: {
              ...layout,
              ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [SPLIT_LEAF]: LATE_PTY_ID }
            }
          },
          terminalPtyIncarnationsByPaneKey: {
            ...current.terminalPtyIncarnationsByPaneKey,
            [`${TAB_ID}:${SPLIT_LEAF}`]: 'initial'
          }
        })
        return { id: LATE_PTY_ID, incarnationId: 'initial' }
      },
      write: () => true,
      kill: (ptyId: string) => {
        killed.push(ptyId)
        return true
      },
      getForegroundProcess: async () => null
    } as never)

    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    const launches = internals.agentTerminalLaunches
    const originalDeliverFollowup = launches.deliverFollowup.bind(launches)
    vi.spyOn(launches, 'deliverFollowup').mockImplementation(
      async (terminal, launchOpts, adoptedStablePane) => {
        // Inventory/restart registers a newer process reusing the same PTY ID while the split stays open.
        internals.recordPtyWorktree(LATE_PTY_ID, WORKTREE_ID, {
          connected: true,
          incarnationId: 'next'
        })
        return originalDeliverFollowup(terminal, launchOpts, adoptedStablePane)
      }
    )

    await expect(
      runtime.applyLayoutCommand({
        type: 'splitPane',
        workspace: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: LEAF_A,
        direction: 'vertical',
        newLeafId: SPLIT_LEAF
      })
    ).resolves.toMatchObject({ ok: true })

    // PaneStarter rejects stale start (or sees no matching live winner); the newer incarnation must NOT be killed.
    await runtime
      .ensureRestoredPaneStarted(
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
        { byLayoutCommand: true }
      )
      .catch(() => null)

    expect(killed).toEqual([])
    const stored = internals.mobileSessionTabsByWorktree.get(WORKTREE_ID)
    expect(
      stored?.tabs
        .filter((tab) => tab.type === 'terminal')
        .every((tab) => !tab.parentTabId.includes(':'))
    ).toBe(true)
  })

  it('retries orphan stop on late completion when closePane kill dispatch fails', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal store/command hooks on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    let killAttempts = 0
    const killed: string[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.setPtyController({
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB_ID]!
        internals.store.parts.sessionSnapshots.setWorkspaceSession({
          ...current,
          terminalLayoutsByTabId: {
            ...current.terminalLayoutsByTabId,
            [TAB_ID]: {
              ...layout,
              ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [SPLIT_LEAF]: LATE_PTY_ID }
            }
          }
        })
        return { id: LATE_PTY_ID }
      },
      write: () => true,
      kill: (ptyId: string) => {
        killAttempts += 1
        if (killAttempts === 1) {
          return false
        }
        killed.push(ptyId)
        return true
      },
      getForegroundProcess: async () => null
    } as never)

    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    const launches = internals.agentTerminalLaunches
    const originalDeliverFollowup = launches.deliverFollowup.bind(launches)
    vi.spyOn(launches, 'deliverFollowup').mockImplementation(
      async (terminal, launchOpts, adoptedStablePane) => {
        await internals.applySplitWorkspaceCommand({
          type: 'closePane',
          workspace: WORKTREE_ID,
          tabId: TAB_ID,
          leafId: SPLIT_LEAF
        })
        return originalDeliverFollowup(terminal, launchOpts, adoptedStablePane)
      }
    )

    await runtime.applyLayoutCommand({
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId: TAB_ID,
      leafId: LEAF_A,
      direction: 'vertical',
      newLeafId: SPLIT_LEAF
    })

    await expect(
      runtime.ensureRestoredPaneStarted(
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
        { byLayoutCommand: true }
      )
    ).rejects.toThrow('terminal_handle_stale')

    expect(killAttempts).toBe(2)
    expect(killed).toEqual([LATE_PTY_ID])
  })
})
