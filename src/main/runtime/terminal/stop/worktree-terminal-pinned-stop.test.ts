import { describe, expect, it, vi } from 'vitest'
import {
  LEAF_B,
  PTY_A,
  PTY_B,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { collectPinnedTerminalTabIds, savedTabOfPty } from './worktree-terminal-pinned-tabs'
import { listSleepWorkspaceId } from './worktree-terminal-sleep-key'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const TAB_B_ID = 'tab-2'
const TEAMMATE = { botId: 'bot-1', accountId: 'account-1' }
const TEAMMATE_LIST = teammateTabListKey(TEAMMATE)

// A pin is a promise the user made to that terminal: every in-process close and stop route that
// targets a workspace must leave a pinned tab's PTY running, exactly as the close paths already do.
describe('an in-process stop of a pinned terminal', () => {
  it('leaves a pinned tab’s PTY running and reports nothing stopped', async () => {
    const { runtime, stopped } = await setupMainOwnedWorkspace({ pinned: true })

    const result = await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).not.toContain(PTY_A)
    expect(result.stopped).toBe(0)
  })

  it('still stops the terminal once the user unpins the tab', async () => {
    const { runtime, stopped } = await setupMainOwnedWorkspace({ pinned: false })

    await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).toContain(PTY_A)
  })

  it('honours a pin set while an earlier terminal in the sweep is stopping', async () => {
    const { runtime, stopped, pinTab } = await setupMainOwnedWorkspace({
      extraTabs: [{ id: TAB_B_ID, ptyId: PTY_B, leafId: LEAF_B }]
    })

    const result = await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID,
      stopPty: async (ptyId, stop) => {
        if (ptyId === PTY_A) {
          // The user pins B while A's provider is still exiting.
          pinTab(TAB_B_ID, true)
        }
        return { stopped: await stop(), owner: true }
      }
    })

    expect(stopped).toContain(PTY_A)
    expect(stopped).not.toContain(PTY_B)
    expect(result.stopped).toBe(1)
  })

  it('reads a teammate’s pinned tab from their own workspace in the teammates’ partition', () => {
    const list = TEAMMATE_LIST
    const listWorkspaceId = listSleepWorkspaceId(WORKTREE_ID, list)
    const store = {
      getWorkspaceSessionHostIds: () => ['local'],
      getAllWorkspaceSessionPartitionIds: () => ['local', TEAMMATE_HOMES_SESSION_PARTITION],
      getWorkspaceSession: (hostId: string) =>
        hostId === TEAMMATE_HOMES_SESSION_PARTITION
          ? {
              ...getDefaultWorkspaceSession(),
              tabsByWorktree: {
                [listWorkspaceId]: [{ id: TAB_B_ID, isPinned: true }]
              }
            }
          : { ...getDefaultWorkspaceSession(), tabsByWorktree: {} }
    }

    const pinned = collectPinnedTerminalTabIds(store as never, WORKTREE_ID, list)

    expect(pinned.has(TAB_B_ID)).toBe(true)
  })

  it('reads a teammate tab’s pin from its saved layout when main’s index cannot name it', () => {
    const list = TEAMMATE_LIST
    const listWorkspaceId = listSleepWorkspaceId(WORKTREE_ID, list)
    const store = {
      getWorkspaceSessionHostIds: () => ['local'],
      getAllWorkspaceSessionPartitionIds: () => ['local', TEAMMATE_HOMES_SESSION_PARTITION],
      getWorkspaceSession: (hostId: string) =>
        hostId === TEAMMATE_HOMES_SESSION_PARTITION
          ? {
              ...getDefaultWorkspaceSession(),
              tabsByWorktree: { [listWorkspaceId]: [{ id: TAB_B_ID, isPinned: true }] },
              terminalLayoutsByTabId: {
                [TAB_B_ID]: {
                  root: { type: 'leaf', leafId: LEAF_B },
                  activeLeafId: LEAF_B,
                  expandedLeafId: null,
                  ptyIdsByLeafId: { [LEAF_B]: PTY_B }
                }
              }
            }
          : { ...getDefaultWorkspaceSession(), tabsByWorktree: {} }
    }

    // Main's surface index reads only execution-host partitions, so nothing else names the tab.
    expect(savedTabOfPty(store as never, WORKTREE_ID, PTY_B, list)).toBe(TAB_B_ID)
  })

  it('reads a teammate’s pinned row that has no saved layout entry', () => {
    const list = TEAMMATE_LIST
    const listWorkspaceId = listSleepWorkspaceId(WORKTREE_ID, list)
    const store = {
      getWorkspaceSessionHostIds: () => ['local'],
      getAllWorkspaceSessionPartitionIds: () => ['local', TEAMMATE_HOMES_SESSION_PARTITION],
      getWorkspaceSession: (hostId: string) =>
        hostId === TEAMMATE_HOMES_SESSION_PARTITION
          ? {
              ...getDefaultWorkspaceSession(),
              // A row restored before pane layouts: it holds the PTY, but has no layout to read.
              tabsByWorktree: {
                [listWorkspaceId]: [{ id: TAB_B_ID, ptyId: PTY_B, isPinned: true }]
              },
              terminalLayoutsByTabId: {}
            }
          : { ...getDefaultWorkspaceSession(), tabsByWorktree: {} }
    }

    // Main's surface index cannot name it, and no saved layout does either; the row must.
    expect(savedTabOfPty(store as never, WORKTREE_ID, PTY_B, list)).toBe(TAB_B_ID)
  })

  it('stops a terminal main binds by tab even when no record names it', async () => {
    const { runtime, stopped, dropPtyRecord } = await setupMainOwnedWorkspace({ pinned: false })
    // A saved SSH terminal re-registers after a restart; until then only main's layout names it.
    dropPtyRecord(PTY_A)

    await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).toContain(PTY_A)
  })

  it('leaves a main-bound terminal without a record alone while its tab is pinned', async () => {
    const { runtime, stopped, dropPtyRecord } = await setupMainOwnedWorkspace({ pinned: true })
    dropPtyRecord(PTY_A)

    const result = await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).not.toContain(PTY_A)
    expect(result.stopped).toBe(0)
  })
})
