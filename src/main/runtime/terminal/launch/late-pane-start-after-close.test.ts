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
  PTY_A,
  PTY_B,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import { MainRowStatusMembersCollector } from '../../session-graph/main-row-status-members'
import type { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { deriveRemoteRuntimeTerminalCreateHandle } from '../identity/remote-runtime-terminal-create-identity'

const SPLIT_LEAF = '33333333-3333-4333-8333-333333333333'
const BAD_LEAF_COLON = '44444444-4444-4444-8444-444444444444'
const BAD_LEAF_EMPTY = '55555555-5555-4555-8555-555555555555'
const LATE_PTY_ID = 'pty-split-late'
const ORPHAN_PTY_ID = 'pty-orphan-row'

type RuntimeInternals = {
  store: { setWorkspaceSession: (next: unknown) => void }
  mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  notifyMobileSessionTabsChangedNow: (worktreeId: string, changeSequence: number) => void
  toMobileSessionTabsResult: (
    snapshot: RuntimeMobileSessionTabsSnapshot
  ) => RuntimeMobileSessionTabsResult
  deliverTerminalStartupFollowup: (
    terminal: unknown,
    launchOpts: unknown,
    adoptedStablePane: boolean
  ) => Promise<unknown>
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
  it('does not write a synthetic pty: parentTabId or crash notify when closePane lands before create finishes', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal notification and snapshot state on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    const killed: string[] = []
    const delivered: RuntimeMobileSessionTabsResult[] = []
    const unsubscribe = runtime.onMobileSessionTabsChanged((result) => {
      delivered.push(result)
    })

    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
      runtime.setPtyController({
        spawn: async () => {
          const current = fixture.session()
          const layout = current.terminalLayoutsByTabId[TAB_ID]!
          internals.store.setWorkspaceSession({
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

      // Close the split leaf right after spawn binding and PTY registration, before owned-create publishes its row.
      const originalDeliverFollowup = internals.deliverTerminalStartupFollowup.bind(runtime)
      vi.spyOn(internals, 'deliverTerminalStartupFollowup').mockImplementation(
        async (terminal, launchOpts, adoptedStablePane) => {
          await internals.applySplitWorkspaceCommand({
            type: 'closePane',
            workspace: WORKTREE_ID,
            tabId: TAB_ID,
            leafId: SPLIT_LEAF
          })
          // Flush the microtask so main-owned rows refresh for the close before owned-create resumes.
          await Promise.resolve()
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

      await expect(
        runtime.applyLayoutCommand({
          type: 'equalizePanes',
          workspace: WORKTREE_ID,
          tabId: TAB_ID
        })
      ).resolves.toMatchObject({ ok: true })

      await expect(
        runtime.ensureRestoredPaneStarted(
          { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
          { byLayoutCommand: true }
        )
      ).rejects.toThrow('terminal_handle_stale')

      expect(() => internals.notifyMobileSessionTabsChangedNow(WORKTREE_ID, 999)).not.toThrow()

      const stored = internals.mobileSessionTabsByWorktree.get(WORKTREE_ID)
      expect(stored).toBeDefined()
      const terminalRows = stored!.tabs.filter((tab) => tab.type === 'terminal')
      expect(terminalRows.every((tab) => !tab.parentTabId.includes(':'))).toBe(true)
      expect(terminalRows.map((tab) => tab.leafId).sort()).toEqual([LEAF_A, LEAF_B].sort())
      expect(killed).toEqual([LATE_PTY_ID])
    } finally {
      unsubscribe()
    }
  })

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
    internals.store.setWorkspaceSession({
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
        internals.store.setWorkspaceSession({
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

    const originalDeliverFollowup = internals.deliverTerminalStartupFollowup.bind(runtime)
    vi.spyOn(internals, 'deliverTerminalStartupFollowup').mockImplementation(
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

  it('does not kill a same-ID replacement registered during reveal', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal store/command hooks on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    const killed: string[] = []
    let seenIncarnation: string | undefined

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.setPtyController({
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB_ID]!
        internals.store.setWorkspaceSession({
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

    const originalWindowNotifierFor = internals.windowNotifierFor.bind(runtime)
    let replacedDuringReveal = false
    vi.spyOn(internals, 'windowNotifierFor').mockImplementation((worktreeId) => {
      if (
        !replacedDuringReveal &&
        internals.ptysById.get(LATE_PTY_ID)?.incarnationId === 'initial'
      ) {
        replacedDuringReveal = true
        queueMicrotask(() => {
          internals.recordPtyWorktree(LATE_PTY_ID, WORKTREE_ID, {
            connected: true,
            incarnationId: 'next'
          })
        })
      }
      return originalWindowNotifierFor(worktreeId)
    })

    const originalDeliverFollowup = internals.deliverTerminalStartupFollowup.bind(runtime)
    vi.spyOn(internals, 'deliverTerminalStartupFollowup').mockImplementation(
      (terminal, launchOpts, adoptedStablePane) => {
        seenIncarnation = (terminal as { incarnationId?: string }).incarnationId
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

    await runtime
      .ensureRestoredPaneStarted(
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
        { byLayoutCommand: true }
      )
      .catch(() => null)

    expect(replacedDuringReveal).toBe(true)
    expect(seenIncarnation).toBe('initial')
    expect(killed).toEqual([])
  })

  it('does not kill an unstamped inventory survivor on retry reconciliation before pane restore', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal runtime methods on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    const killed: string[] = []
    const spawn = vi.fn()
    const clientIdentity = 'mobile-client-1'
    const mutationId = 'retry-mutation-1'
    const terminalHandle = deriveRemoteRuntimeTerminalCreateHandle(
      clientIdentity,
      WORKTREE_ID,
      mutationId
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listProcesses, spawn, write and kill are the controller calls exercised by reconciliation.
    runtime.setPtyController({
      spawn,
      listProcesses: async () => [
        {
          id: 'survivor',
          pid: 4242,
          title: 'Shell',
          worktreeId: WORKTREE_ID,
          terminalHandle
        }
      ],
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

    await expect(
      internals.createRuntimeOwnedMobileSessionTerminal(WORKTREE_ID, true, undefined, {
        createMutation: { clientIdentity, id: mutationId }
      })
    ).rejects.toThrow('terminal_handle_stale')

    expect(spawn).not.toHaveBeenCalled()
    expect(killed).toEqual([])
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
        internals.store.setWorkspaceSession({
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

    const originalDeliverFollowup = internals.deliverTerminalStartupFollowup.bind(runtime)
    vi.spyOn(internals, 'deliverTerminalStartupFollowup').mockImplementation(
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

  it('skips and logs invalid terminal rows in projection, notify, and status members without crashing main', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise internal notification and snapshot state on OrcaRuntimeService.
    const internals = runtime as unknown as RuntimeInternals
    runtime.registerPty(ORPHAN_PTY_ID, WORKTREE_ID, null)

    const existing = internals.mobileSessionTabsByWorktree.get(WORKTREE_ID)!
    const poisoned: RuntimeMobileSessionTabsSnapshot = {
      ...existing,
      snapshotVersion: existing.snapshotVersion + 1,
      tabs: [
        ...existing.tabs,
        {
          type: 'terminal',
          id: `pty:${ORPHAN_PTY_ID}::${BAD_LEAF_COLON}`,
          parentTabId: `pty:${ORPHAN_PTY_ID}`,
          leafId: BAD_LEAF_COLON,
          ptyId: ORPHAN_PTY_ID,
          title: 'Terminal',
          isActive: false
        },
        {
          type: 'terminal',
          id: `::${BAD_LEAF_EMPTY}`,
          parentTabId: '',
          leafId: BAD_LEAF_EMPTY,
          ptyId: ORPHAN_PTY_ID,
          title: 'Terminal',
          isActive: false
        }
      ]
    }
    internals.mobileSessionTabsByWorktree.set(WORKTREE_ID, poisoned)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unsubscribe = runtime.onMobileSessionTabsChanged(() => {})

    try {
      expect(() => internals.notifyMobileSessionTabsChangedNow(WORKTREE_ID, 1000)).not.toThrow()

      const projected = internals.toMobileSessionTabsResult(poisoned)
      const projectedLeaves = projected.tabs
        .filter((tab) => tab.type === 'terminal')
        .map((tab) => tab.leafId)
        .sort()
      expect(projectedLeaves).toEqual([LEAF_A, LEAF_B].sort())
      expect(warn).toHaveBeenCalled()

      const collector = new MainRowStatusMembersCollector()
      const members = new Map()
      expect(() =>
        collector.collect(
          {
            owned: new Set([WORKTREE_ID]),
            snapshots: internals.mobileSessionTabsByWorktree,
            tabs: new Map(),
            leaves: new Map(),
            getLeafKey: (tabId, leafId) => `${tabId}::${leafId}`
          },
          members,
          new Set(),
          new Set(),
          new Map(),
          new Set([WORKTREE_ID])
        )
      ).not.toThrow()
      expect([...members.keys()].sort()).toEqual(
        [`${TAB_ID}:${LEAF_A}`, `${TAB_ID}:${LEAF_B}`].sort()
      )
      expect(PTY_A).toBeTruthy()
      expect(PTY_B).toBeTruthy()
    } finally {
      warn.mockRestore()
      unsubscribe()
    }
  })
})
