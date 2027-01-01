// Rapid split -> equalize -> close race: a late pane start must not synthesize an invalid `pty:` parentTabId
// into mobileSessionTabs, and projection/notify must skip and log any invalid terminal row instead of crashing main.
import { describe, expect, it, vi } from 'vitest'
import {
  LEAF_A,
  LEAF_B,
  PTY_B,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentTerminalLaunches } from './agent-terminal-launches'

const SPLIT_LEAF = '33333333-3333-4333-8333-333333333333'
const LATE_PTY_ID = 'pty-split-late'

type Followup = AgentTerminalLaunches['deliverFollowup']

/** Runs `during` while a started pane's launch follow-up is still being delivered. */
function duringFollowup(runtime: OrcaRuntimeService, during: () => unknown): void {
  const launches: { deliverFollowup(...args: Parameters<Followup>): unknown } =
    runtime.parts.launches['agentLaunches'].agentTerminalLaunches
  const deliver = launches.deliverFollowup.bind(launches)
  vi.spyOn(launches, 'deliverFollowup').mockImplementation(async (...args) => {
    await during()
    return deliver(...args)
  })
}

describe('late pane start racing rapid split/equalize/close', () => {
  it('does not kill a newer incarnation reusing the same PTY ID when closing a stale leaf', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    const killed: string[] = []
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: (ptyId: string) => {
        killed.push(ptyId)
        return true
      },
      getForegroundProcess: async () => null
    })

    const current = fixture.session()
    fixture.setSession({
      ...current,
      terminalPtyIncarnationsByPaneKey: {
        ...current.terminalPtyIncarnationsByPaneKey,
        [`${TAB_ID}:${LEAF_B}`]: 'old'
      }
    })
    runtime.parts.registry.recordPtyWorktree(PTY_B, WORKTREE_ID, {
      connected: true,
      incarnationId: 'current'
    })

    await expect(
      runtime.parts.layout['applySplitWorkspaceCommand']({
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
    const killed: string[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.parts.ptyHost.setPtyController({
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB_ID]!
        fixture.setSession({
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

    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    duringFollowup(runtime, () => {
      // Inventory/restart registers a newer process reusing the same PTY ID while the split stays open.
      runtime.parts.registry.recordPtyWorktree(LATE_PTY_ID, WORKTREE_ID, {
        connected: true,
        incarnationId: 'next'
      })
    })

    await expect(
      runtime.parts.layout.applyLayoutCommand({
        type: 'splitPane',
        workspace: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: LEAF_A,
        direction: 'vertical',
        newLeafId: SPLIT_LEAF
      })
    ).resolves.toMatchObject({ ok: true })

    // PaneStarter rejects stale start (or sees no matching live winner); the newer incarnation must NOT be killed.
    await runtime.parts.restoredPanes
      .ensureRestoredPaneStarted(
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
        { byLayoutCommand: true }
      )
      .catch(() => null)

    expect(killed).toEqual([])
    const stored = runtime.parts.tabs.mobileSessionTabsByWorktree.get(WORKTREE_ID)
    expect(
      stored?.tabs
        .filter((tab) => tab.type === 'terminal')
        .every((tab) => !tab.parentTabId.includes(':'))
    ).toBe(true)
  })

  it('retries orphan stop on late completion when closePane kill dispatch fails', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const { runtime } = fixture
    let killAttempts = 0
    const killed: string[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
    runtime.parts.ptyHost.setPtyController({
      spawn: async () => {
        const current = fixture.session()
        const layout = current.terminalLayoutsByTabId[TAB_ID]!
        fixture.setSession({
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

    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })

    duringFollowup(runtime, () => {
      return runtime.parts.layout['applySplitWorkspaceCommand']({
        type: 'closePane',
        workspace: WORKTREE_ID,
        tabId: TAB_ID,
        leafId: SPLIT_LEAF
      })
    })

    await runtime.parts.layout.applyLayoutCommand({
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId: TAB_ID,
      leafId: LEAF_A,
      direction: 'vertical',
      newLeafId: SPLIT_LEAF
    })

    await expect(
      runtime.parts.restoredPanes.ensureRestoredPaneStarted(
        { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: SPLIT_LEAF },
        { byLayoutCommand: true }
      )
    ).rejects.toThrow('terminal_handle_stale')

    expect(killAttempts).toBe(2)
    expect(killed).toEqual([LATE_PTY_ID])
  })
})

it('answers a create at once, asking nothing of a window that is not listening yet', async () => {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime } = fixture
  const reveal = vi.fn(async () => ({ tabId: 'tab-new' }))
  runtime.parts.window.windowOwnership.setPorts({
    windows: {
      ...createNoopWindowOwnershipPorts().windows,
      isLive: () => true,
      isReady: () => false
    }
  })
  runtime.parts.window.setNotifier(quietRuntimeNotifier({ revealTerminalSession: reveal }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a create makes.
  runtime.parts.ptyHost.setPtyController({
    spawn: async ({ tabId, leafId }: { tabId: string; leafId: string }) => {
      const current = fixture.session()
      const layout = {
        ...current.terminalLayoutsByTabId[tabId]!,
        ptyIdsByLeafId: { [leafId]: 'pty-new' }
      }
      fixture.setSession({
        ...current,
        terminalLayoutsByTabId: { ...current.terminalLayoutsByTabId, [tabId]: layout }
      })
      return { id: 'pty-new' }
    },
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  } as never)
  vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })

  const created = await runtime.parts.launches.createTerminal(`id:${WORKTREE_ID}`)

  expect(created).toMatchObject({ ptyId: 'pty-new', surface: 'background' })
  expect(reveal).not.toHaveBeenCalled()
})
