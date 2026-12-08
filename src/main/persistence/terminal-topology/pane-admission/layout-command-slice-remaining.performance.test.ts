// Perf contract (scale-audit F2): remaining layout commands (browser tabs/pages, default tabs,
// movePaneToNewTab, moveTabToWorkspace, renameEditorFiles, openRoomTab, openSimulatorTab, plus
// window-pane-detach & cross-partition-tab-move) loaded the entire partition (~150-445 ms at
// Jinjing scale vs <0.5 ms sliced). Each must load only its targeted/tied workspaces and match
// a full-partition recompute.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  CommandOf,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { updateLegacyPersistence } from '../../../../shared/workspace-layout/persistence/workspace-layout-legacy-persistence'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as WorkspaceLoad from '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  heldLayoutLoadContext,
  heldLayoutOfModel,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import { resolveWindowPaneDetach } from '../pane-moves/window-pane-detach'
import { moveTabAcrossPartitions } from '../pane-moves/cross-partition-tab-move'
import { applyCommandToSession } from './terminal-pane-admission'

const work = vi.hoisted(() => ({ loads: 0 }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

const key = (n: number, prefix = 'repo-1'): string => `${prefix}::/fleet/w${n}`
const leafA = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0001-4000-8000-000000000000`
const leafB = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0002-4000-8000-000000000000`

function fleet(workspaces: number, prefix = 'repo-1'): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n, prefix)
    const tabId = `${prefix}-t${n}`
    const fileId = `/fleet/w${n}/index.ts`
    const btId = `${prefix}-bt${n}`
    const pageId = `${prefix}-bp${n}`
    const groupId = `${prefix}-g${n}`
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] =
      n === 7
        ? {
            root: {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'leaf', leafId: leafA(n) },
              second: { type: 'leaf', leafId: leafB(n) }
            },
            activeLeafId: leafA(n),
            expandedLeafId: null
          }
        : {
            root: { type: 'leaf', leafId: leafA(n) },
            activeLeafId: leafA(n),
            expandedLeafId: null
          }
    session.openFilesByWorktree![wt] = [
      {
        filePath: fileId,
        relativePath: 'index.ts',
        worktreeId: wt,
        language: 'typescript'
      }
    ]
    session.browserTabsByWorktree![wt] = [
      {
        id: btId,
        worktreeId: wt,
        url: 'https://example.com',
        title: 'Example',
        loading: false,
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        pageIds: [pageId],
        createdAt: 1
      }
    ]
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 0,
        createdAt: 1
      },
      {
        id: fileId,
        entityId: fileId,
        worktreeId: wt,
        contentType: 'editor',
        label: 'index.ts',
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 1,
        createdAt: 2
      },
      {
        id: btId,
        entityId: btId,
        worktreeId: wt,
        contentType: 'browser',
        label: 'Example',
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 2,
        createdAt: 3
      }
    ]
    session.tabGroups![wt] = [
      { id: groupId, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId, fileId, btId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
  }
  return session
}

function fullRecomputeCommand(session: WorkspaceSessionState, command: LayoutCommand) {
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  const applied = applyLayoutCommand(loaded.layout, command, {
    mintId: () => 'fixed-mint-id',
    mintLeafId: () => '00000000-0000-4000-8000-ffffffffffff',
    now: () => 12345
  })
  if (!applied.ok) {
    return { ok: false as const, code: applied.code, session: null }
  }
  const patched =
    applied.model === loaded.layout
      ? null
      : patchStoredSession(
          session,
          saveWorkspaceLayout(loaded),
          saveWorkspaceLayout({ ...loaded, layout: applied.model })
        )
  return {
    ok: true as const,
    result: applied.result,
    session: patched === session ? null : patched
  }
}

function fullRecomputeCrossPartitionMove(
  from: {
    hostId: typeof LOCAL_EXECUTION_HOST_ID
    session: WorkspaceSessionState
    views?: PartitionHeldLayout
  },
  to: { hostId: `ssh:${string}`; session: WorkspaceSessionState; views?: PartitionHeldLayout },
  command: CommandOf<'moveTabToWorkspace'>
) {
  const ctx = (views?: PartitionHeldLayout) =>
    views ? { ...nameBasedLoadContext(), ...heldLayoutLoadContext(views) } : nameBasedLoadContext()
  const loadedFrom = loadWorkspaceLayoutWithoutReport(from.hostId, from.session, ctx(from.views))
  const loadedTo = loadWorkspaceLayoutWithoutReport(to.hostId, to.session, ctx(to.views))
  const joined = {
    ...loadedFrom.layout,
    workspaces: {
      ...loadedTo.layout.workspaces,
      ...loadedFrom.layout.workspaces,
      ...(loadedTo.layout.workspaces[command.toWorkspace]
        ? { [command.toWorkspace]: loadedTo.layout.workspaces[command.toWorkspace]! }
        : {})
    }
  }
  const applied = applyLayoutCommand(joined, command, {
    mintId: () => 'fixed-mint-id',
    mintLeafId: () => '00000000-0000-4000-8000-ffffffffffff',
    now: () => 12345
  })
  if (!applied.ok) {
    return { value: { ok: false as const, code: applied.code }, sessions: null }
  }
  const fromAfter = {
    ...loadedFrom.layout,
    workspaces: {
      ...loadedFrom.layout.workspaces,
      [command.workspace]: applied.model.workspaces[command.workspace]!
    }
  }
  const toAfter = {
    ...loadedTo.layout,
    workspaces: {
      ...loadedTo.layout.workspaces,
      [command.toWorkspace]: applied.model.workspaces[command.toWorkspace]!
    }
  }
  const write = (
    stored: WorkspaceSessionState,
    loaded: typeof loadedFrom,
    after: typeof fromAfter
  ) =>
    patchStoredSession(
      stored,
      saveWorkspaceLayout(loaded),
      saveWorkspaceLayout({ ...loaded, layout: updateLegacyPersistence(loaded.layout, after) })
    )
  return {
    value: { ok: true as const, result: applied.result },
    sessions: {
      from: write(from.session, loadedFrom, fromAfter),
      to: write(to.session, loadedTo, toAfter)
    },
    ...(from.views && to.views
      ? { views: { from: heldLayoutOfModel(fromAfter), to: heldLayoutOfModel(toAfter) } }
      : {})
  }
}

describe('remaining layout commands sliced load perf contract & oracle', () => {
  it('loads only 1 workspace of 2,000 for single-workspace browser, default-tab, room, simulator, and pane-detach commands', () => {
    const session = fleet(2_000)
    const cases: { name: string; command: LayoutCommand }[] = [
      {
        name: 'openBrowserTab',
        command: {
          type: 'openBrowserTab',
          workspace: key(7),
          tabId: 'bt-new',
          browserTabId: 'bt-new',
          pageId: 'bp-new',
          createdAt: 100
        }
      },
      {
        name: 'openBrowserPage',
        command: {
          type: 'openBrowserPage',
          workspace: key(7),
          browserTabId: 'repo-1-bt7',
          pageId: 'bp-added'
        }
      },
      {
        name: 'closeBrowserPage',
        command: {
          type: 'closeBrowserPage',
          workspace: key(7),
          browserTabId: 'repo-1-bt7',
          pageId: 'repo-1-bp7'
        }
      },
      {
        name: 'replaceTabContent',
        command: {
          type: 'replaceTabContent',
          workspace: key(7),
          replacement: {
            kind: 'browser-page',
            browserTabId: 'repo-1-bt7',
            pageId: 'repo-1-bp7',
            newPageId: 'bp-replaced'
          }
        }
      },
      {
        name: 'setBrowserTabProfile',
        command: {
          type: 'setBrowserTabProfile',
          workspace: key(7),
          browserTabId: 'repo-1-bt7',
          profileId: 'prof-1',
          sessionPartition: 'persist:prof-1'
        }
      },
      {
        name: 'setDefaultTabsApplied',
        command: { type: 'setDefaultTabsApplied', workspace: key(7) }
      },
      {
        name: 'applyDefaultTabs',
        command: {
          type: 'applyDefaultTabs',
          workspace: key(7),
          tabs: [{ tabId: 'def-tab-1', leafId: '00000000-0000-4000-8000-aaaaaaaaaaaa' }]
        }
      },
      {
        name: 'openRoomTab',
        command: {
          type: 'openRoomTab',
          workspace: key(7),
          tabId: 'room-tab-1',
          botGroupId: 'bot-grp-1',
          createdAt: 100
        }
      },
      {
        name: 'openSimulatorTab',
        command: {
          type: 'openSimulatorTab',
          workspace: key(7),
          tabId: 'sim-tab-1',
          createdAt: 100
        }
      },
      {
        name: 'movePaneToNewTab',
        command: {
          type: 'movePaneToNewTab',
          workspace: key(7),
          tabId: 'repo-1-t7',
          leafId: leafB(7),
          windowDetach: { ptyId: null, tabId: 'detached-tab-1' }
        }
      },
      {
        name: 'renameEditorFiles',
        command: {
          type: 'renameEditorFiles',
          workspace: key(7),
          renames: [
            {
              fileId: '/fleet/w7/index.ts',
              newFileId: '/fleet/w7/main.ts'
            }
          ]
        }
      }
    ]

    for (const { name, command } of cases) {
      work.loads = 0
      const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
      expect(change.value.ok, `${name} should succeed`).toBe(true)
      expect(work.loads, `${name} should load only 1 workspace`).toBe(1)
    }
  })

  it('loads only 2 workspaces of 2,000 for moveTabToWorkspace, resolveWindowPaneDetach, and cross-partition move', () => {
    const session = fleet(2_000)

    work.loads = 0
    const moveRes = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'moveTabToWorkspace',
      workspace: key(7),
      toWorkspace: key(8),
      groupId: 'repo-1-g8',
      tabs: [
        {
          tabId: '/fleet/w7/index.ts',
          newTabId: '/fleet/w8/moved.ts',
          newEntityId: '/fleet/w8/moved.ts'
        }
      ]
    })
    expect(moveRes.value.ok).toBe(true)
    expect(work.loads).toBe(2)

    work.loads = 0
    const detachRes = resolveWindowPaneDetach(
      [{ hostId: LOCAL_EXECUTION_HOST_ID, session }],
      [LOCAL_EXECUTION_HOST_ID],
      {
        type: 'movePaneToNewTab',
        workspace: key(7),
        tabId: 'repo-1-t7',
        leafId: leafB(7),
        windowDetach: { ptyId: null, tabId: 'detached-tab-2' }
      }
    )
    expect(detachRes && 'command' in detachRes).toBe(true)
    expect(work.loads).toBe(1)

    const remoteSession = fleet(500, 'ssh-1')
    work.loads = 0
    const crossRes = moveTabAcrossPartitions(
      { hostId: LOCAL_EXECUTION_HOST_ID, session },
      { hostId: 'ssh:host-1', session: remoteSession },
      {
        type: 'moveTabToWorkspace',
        workspace: key(7),
        toWorkspace: key(3, 'ssh-1'),
        groupId: 'ssh-1-g3',
        tabs: [
          {
            tabId: '/fleet/w7/index.ts',
            newTabId: '/fleet/w3/cross.ts',
            newEntityId: '/fleet/w3/cross.ts'
          }
        ]
      }
    )
    expect(crossRes.value.ok).toBe(true)
    expect(work.loads).toBe(2)
  })

  it('ties cross-workspace browser page collisions and matches full-recompute oracle', () => {
    const session = fleet(30)
    // Colliding pageId held by workspace 12 must refuse with page_exists on workspace 7!
    const collideCmds: LayoutCommand[] = [
      {
        type: 'openBrowserPage',
        workspace: key(7),
        browserTabId: 'repo-1-bt7',
        pageId: 'repo-1-bp12'
      },
      {
        type: 'openBrowserTab',
        workspace: key(7),
        tabId: 'bt-collide',
        browserTabId: 'bt-collide',
        pageId: 'repo-1-bp12',
        createdAt: 100
      },
      {
        type: 'replaceTabContent',
        workspace: key(7),
        replacement: {
          kind: 'browser-page',
          browserTabId: 'repo-1-bt7',
          pageId: 'repo-1-bp7',
          newPageId: 'repo-1-bp12'
        }
      },
      {
        type: 'renameEditorFiles',
        workspace: key(7),
        renames: [
          {
            fileId: '/fleet/w7/index.ts',
            newFileId: '/fleet/w12/index.ts'
          }
        ]
      },
      {
        type: 'moveTabToWorkspace',
        workspace: key(7),
        toWorkspace: key(8),
        groupId: 'repo-1-g8',
        tabs: [
          {
            tabId: '/fleet/w7/index.ts',
            newTabId: '/fleet/w12/index.ts',
            newEntityId: '/fleet/w12/index.ts'
          }
        ]
      }
    ]

    for (const cmd of collideCmds) {
      const sliced = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, cmd)
      const full = fullRecomputeCommand(session, cmd)
      expect(sliced.value.ok).toBe(false)
      expect(full.ok).toBe(false)
      if (!sliced.value.ok && !full.ok) {
        expect(sliced.value.code).toBe(full.code)
      }
    }

    // Success parity check against full-recompute oracle for deterministic commands
    const successCmds: LayoutCommand[] = [
      {
        type: 'openBrowserTab',
        workspace: key(7),
        tabId: 'bt-ok',
        browserTabId: 'bt-ok',
        pageId: 'bp-ok',
        createdAt: 12345
      },
      {
        type: 'openBrowserPage',
        workspace: key(7),
        browserTabId: 'repo-1-bt7',
        pageId: 'bp-added'
      },
      {
        type: 'closeBrowserPage',
        workspace: key(7),
        browserTabId: 'repo-1-bt7',
        pageId: 'repo-1-bp7'
      },
      {
        type: 'setDefaultTabsApplied',
        workspace: key(7)
      },
      {
        type: 'openRoomTab',
        workspace: key(7),
        tabId: 'room-ok',
        botGroupId: 'bot-g',
        createdAt: 12345
      },
      {
        type: 'openSimulatorTab',
        workspace: key(7),
        tabId: 'sim-ok',
        createdAt: 12345
      },
      {
        type: 'renameEditorFiles',
        workspace: key(7),
        renames: [
          {
            fileId: '/fleet/w7/index.ts',
            newFileId: '/fleet/w7/renamed.ts'
          }
        ]
      },
      {
        type: 'moveTabToWorkspace',
        workspace: key(7),
        toWorkspace: key(8),
        groupId: 'repo-1-g8',
        tabs: [
          {
            tabId: '/fleet/w7/index.ts',
            newTabId: '/fleet/w8/moved-ok.ts',
            newEntityId: '/fleet/w8/moved-ok.ts'
          }
        ]
      }
    ]

    for (const cmd of successCmds) {
      const sliced = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, cmd)
      const full = fullRecomputeCommand(session, cmd)
      expect(sliced.value.ok, `${cmd.type}`).toBe(true)
      expect(full.ok, `${cmd.type}`).toBe(true)
      expect(sliced.session, `${cmd.type} session parity`).toEqual(full.session)
    }
  })

  it('refuses source- and target-partition newTabId collisions and matches full load for cross-partition moves', () => {
    const localSession = fleet(30)
    const remoteSession = fleet(10, 'ssh-1')

    // Source-partition collision: local w12 already holds /fleet/w12/index.ts.
    const sourceCollideCmd: CommandOf<'moveTabToWorkspace'> = {
      type: 'moveTabToWorkspace',
      workspace: key(7),
      toWorkspace: key(3, 'ssh-1'),
      groupId: 'ssh-1-g3',
      tabs: [
        {
          tabId: '/fleet/w7/index.ts',
          newTabId: '/fleet/w12/index.ts',
          newEntityId: '/fleet/w12/index.ts'
        }
      ]
    }
    const sourceSliced = moveTabAcrossPartitions(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession },
      { hostId: 'ssh:host-1', session: remoteSession },
      sourceCollideCmd
    )
    const sourceFull = fullRecomputeCrossPartitionMove(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession },
      { hostId: 'ssh:host-1', session: remoteSession },
      sourceCollideCmd
    )
    expect(sourceSliced.value).toEqual({ ok: false, code: 'tab_exists' })
    expect(sourceSliced).toEqual(sourceFull)

    // Target-partition collision: remote w5 already holds /fleet/w5/index.ts.
    const targetCollideCmd: CommandOf<'moveTabToWorkspace'> = {
      type: 'moveTabToWorkspace',
      workspace: key(7),
      toWorkspace: key(3, 'ssh-1'),
      groupId: 'ssh-1-g3',
      tabs: [
        {
          tabId: '/fleet/w7/index.ts',
          newTabId: '/fleet/w5/index.ts',
          newEntityId: '/fleet/w5/index.ts'
        }
      ]
    }
    const targetSliced = moveTabAcrossPartitions(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession },
      { hostId: 'ssh:host-1', session: remoteSession },
      targetCollideCmd
    )
    const targetFull = fullRecomputeCrossPartitionMove(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession },
      { hostId: 'ssh:host-1', session: remoteSession },
      targetCollideCmd
    )
    expect(targetSliced.value).toEqual({ ok: false, code: 'tab_exists' })
    expect(targetSliced).toEqual(targetFull)

    // Succeeding move with held empty-group views on untouched workspaces in both partitions.
    const localViews: PartitionHeldLayout = {
      [key(2)]: {
        emptyGroups: [
          {
            groupId: 'repo-1-empty-2',
            split: { besideGroupId: 'repo-1-g2', direction: 'right', ratio: 0.5 }
          }
        ]
      }
    }
    const remoteViews: PartitionHeldLayout = {
      [key(4, 'ssh-1')]: {
        emptyGroups: [
          {
            groupId: 'ssh-1-empty-4',
            split: { besideGroupId: 'ssh-1-g4', direction: 'right', ratio: 0.5 }
          }
        ]
      }
    }
    const successCmd: CommandOf<'moveTabToWorkspace'> = {
      type: 'moveTabToWorkspace',
      workspace: key(7),
      toWorkspace: key(3, 'ssh-1'),
      groupId: 'ssh-1-g3',
      tabs: [
        {
          tabId: '/fleet/w7/index.ts',
          newTabId: '/fleet/w3/moved-cross.ts',
          newEntityId: '/fleet/w3/moved-cross.ts'
        }
      ]
    }
    const okSliced = moveTabAcrossPartitions(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession, views: localViews },
      { hostId: 'ssh:host-1', session: remoteSession, views: remoteViews },
      successCmd
    )
    const okFull = fullRecomputeCrossPartitionMove(
      { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession, views: localViews },
      { hostId: 'ssh:host-1', session: remoteSession, views: remoteViews },
      successCmd
    )
    expect(okSliced.value.ok).toBe(true)
    expect(okSliced).toEqual(okFull)
  })
})
