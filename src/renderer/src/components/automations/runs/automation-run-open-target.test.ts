import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationAuthorityRef } from '#shared/automations/ownership/automation-owner-ref'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeRun } from '../automations-page-fixtures'
import { resolveAutomationRunTarget } from './automation-run-open-target'

const ENV = 'env-1'
const HOST = 'runtime:env-1'
const WORKTREE = 'repo-1::/work/tree'
const LEAF = '11111111-1111-4111-8111-111111111111'
const OTHER_LEAF = '22222222-2222-4222-8222-222222222222'
const MIRRORED_TAB = 'web-terminal-host-tab'
const MOVED_MIRRORED_TAB = 'web-terminal-host-tab-2'
const DUPLICATE_MIRRORED_TAB = 'web-terminal-host-tab-3'
const MIRRORED_PTY = 'remote:env-1@@term-1'
const NEW_MIRRORED_PTY = 'remote:env-1@@term-2'
const OTHER_PTY = 'remote:env-1@@term-old'
const AUTHORITY: AutomationAuthorityRef = {
  kind: 'runtime',
  environmentId: ENV,
  pairingRevision: 7
}

const pairedRun = makeRun({
  workspaceId: WORKTREE,
  terminalPaneKey: `host-tab:${LEAF}`,
  terminalPtyId: 'host-pty-run'
})

const pairedState: Parameters<typeof resolveAutomationRunTarget>[0] = {
  repos: [
    {
      id: 'repo-1',
      path: '/work/repo',
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: HOST
    }
  ],
  worktreesByRepo: {
    'repo-1': [makeWorktree({ id: WORKTREE, repoId: 'repo-1', hostId: HOST })]
  },
  folderWorkspaces: [],
  projectGroups: [],
  settings: null,
  runtimeEnvironments: [publicRuntimeEnvironment({ id: ENV, pairingRevision: 7 })],
  tabsByWorktree: {},
  unifiedTabsByWorktree: {
    [WORKTREE]: [
      {
        id: MIRRORED_TAB,
        entityId: MIRRORED_TAB,
        groupId: 'group-1',
        worktreeId: WORKTREE,
        executionHostId: HOST,
        contentType: 'terminal',
        label: 'Run',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  },
  terminalLayoutsByTabId: {
    [MIRRORED_TAB]: {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF]: MIRRORED_PTY }
    }
  },
  ptyIdsByTabId: { [MIRRORED_TAB]: [MIRRORED_PTY] }
}

const mirroredPane = {
  tabId: MIRRORED_TAB,
  paneKey: `${MIRRORED_TAB}:${LEAF}`,
  leafId: LEAF,
  ptyId: MIRRORED_PTY
}

const movedPairedState: Parameters<typeof resolveAutomationRunTarget>[0] = {
  ...pairedState,
  unifiedTabsByWorktree: {
    [WORKTREE]: [
      ...(pairedState.unifiedTabsByWorktree[WORKTREE] ?? []),
      {
        id: MOVED_MIRRORED_TAB,
        entityId: MOVED_MIRRORED_TAB,
        groupId: 'group-1',
        worktreeId: WORKTREE,
        executionHostId: HOST,
        contentType: 'terminal',
        label: 'Run',
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: 2
      }
    ]
  },
  terminalLayoutsByTabId: {
    [MIRRORED_TAB]: {
      root: { type: 'leaf', leafId: OTHER_LEAF },
      activeLeafId: OTHER_LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [OTHER_LEAF]: OTHER_PTY }
    },
    [MOVED_MIRRORED_TAB]: {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF]: MIRRORED_PTY }
    }
  },
  ptyIdsByTabId: {
    [MIRRORED_TAB]: [OTHER_PTY],
    [MOVED_MIRRORED_TAB]: [MIRRORED_PTY]
  }
}

const movedMirroredPane = {
  tabId: MOVED_MIRRORED_TAB,
  paneKey: `${MOVED_MIRRORED_TAB}:${LEAF}`,
  leafId: LEAF,
  ptyId: MIRRORED_PTY
}

const movedPairedStateNewHandle: Parameters<typeof resolveAutomationRunTarget>[0] = {
  ...movedPairedState,
  terminalLayoutsByTabId: {
    [MIRRORED_TAB]: movedPairedState.terminalLayoutsByTabId[MIRRORED_TAB],
    [MOVED_MIRRORED_TAB]: {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF]: NEW_MIRRORED_PTY }
    }
  },
  ptyIdsByTabId: {
    [MIRRORED_TAB]: [OTHER_PTY],
    [MOVED_MIRRORED_TAB]: [NEW_MIRRORED_PTY]
  }
}

const duplicateMovedPairedState: Parameters<typeof resolveAutomationRunTarget>[0] = {
  ...movedPairedState,
  unifiedTabsByWorktree: {
    [WORKTREE]: [
      ...(movedPairedState.unifiedTabsByWorktree[WORKTREE] ?? []),
      {
        id: DUPLICATE_MIRRORED_TAB,
        entityId: DUPLICATE_MIRRORED_TAB,
        groupId: 'group-1',
        worktreeId: WORKTREE,
        executionHostId: HOST,
        contentType: 'terminal',
        label: 'Run duplicate',
        customLabel: null,
        color: null,
        sortOrder: 2,
        createdAt: 3
      }
    ]
  },
  terminalLayoutsByTabId: {
    ...movedPairedState.terminalLayoutsByTabId,
    [DUPLICATE_MIRRORED_TAB]: {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF]: NEW_MIRRORED_PTY }
    }
  },
  ptyIdsByTabId: {
    ...movedPairedState.ptyIdsByTabId,
    [DUPLICATE_MIRRORED_TAB]: [NEW_MIRRORED_PTY]
  }
}

let stopRoutes: (() => void) | undefined

/** The server's frames draw the workspace and bind the run's pane to `ptyId`, in the server's own ids. */
function serverBindsRunPaneTo(ptyId: string): void {
  const layout: PublishedWorkspaceLayout = {
    worktreeId: WORKTREE,
    groups: [{ id: 'group-1', tabIds: ['host-tab'] }],
    tabs: [
      {
        id: 'host-tab',
        kind: 'terminal',
        entityId: 'host-tab',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF },
          panes: [{ leafId: LEAF, ptyId, terminalHandle: 'term-1' }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
  stopRoutes = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
    worktreeId === WORKTREE
      ? {
          environmentId: ENV,
          serverTabId: () => 'host-tab',
          desktopTabId: () => MIRRORED_TAB,
          redraw: () => {},
          serverLayout: () => layout
        }
      : null
  )
}

afterEach(() => {
  stopRoutes?.()
  stopRoutes = undefined
})

/** The server's frames show the run's pane in a second tab while the old tab keeps only another pane. */
function serverMovesRunPaneToAnotherTab(movedPtyId = 'host-pty-run', movedHandle = 'term-1'): void {
  const layout: PublishedWorkspaceLayout = {
    worktreeId: WORKTREE,
    groups: [{ id: 'group-1', tabIds: ['host-tab', 'host-tab-2'] }],
    tabs: [
      {
        id: 'host-tab',
        kind: 'terminal',
        entityId: 'host-tab',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: OTHER_LEAF },
          panes: [{ leafId: OTHER_LEAF, ptyId: 'host-pty-other', terminalHandle: 'term-old' }]
        }
      },
      {
        id: 'host-tab-2',
        kind: 'terminal',
        entityId: 'host-tab-2',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        terminal: {
          root: { type: 'leaf', leafId: LEAF },
          panes: [{ leafId: LEAF, ptyId: movedPtyId, terminalHandle: movedHandle }]
        }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
  stopRoutes = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
    worktreeId === WORKTREE
      ? {
          environmentId: ENV,
          serverTabId: (desktopTabId) =>
            desktopTabId === MOVED_MIRRORED_TAB ? 'host-tab-2' : 'host-tab',
          desktopTabId: (serverTabId) =>
            serverTabId === 'host-tab-2' ? MOVED_MIRRORED_TAB : MIRRORED_TAB,
          redraw: () => {},
          serverLayout: () => layout
        }
      : null
  )
}

// Opening a reused pane as the run sends the user's next keystrokes to an unrelated process.
describe('paired automation run terminal identity', () => {
  it('rejects a mirrored pane the server has bound to another PTY', () => {
    serverBindsRunPaneTo('host-pty-other')

    expect(resolveAutomationRunTarget(pairedState, pairedRun, AUTHORITY)).toMatchObject({
      terminalTarget: null,
      paneRebound: true,
      worktree: { id: WORKTREE },
      viewState: { availability: 'workspace', canOpen: true }
    })
    expect(
      resolveAutomationRunTarget(pairedState, { ...pairedRun, dispatchedAt: null }, AUTHORITY)
    ).toMatchObject({
      terminalTarget: null,
      paneRebound: true,
      viewState: { availability: 'terminal' }
    })
  })

  it('opens the mirrored pane the server still binds to the run PTY', () => {
    serverBindsRunPaneTo('host-pty-run')

    expect(resolveAutomationRunTarget(pairedState, pairedRun, AUTHORITY)).toMatchObject({
      terminalTarget: mirroredPane,
      paneRebound: false,
      viewState: { availability: 'terminal', canOpen: true }
    })
  })

  it('opens the mirrored pane when an older server publishes no layout', () => {
    expect(resolveAutomationRunTarget(pairedState, pairedRun, AUTHORITY)).toMatchObject({
      terminalTarget: mirroredPane,
      paneRebound: false,
      viewState: { availability: 'terminal', canOpen: true }
    })
  })

  it('does not hand a rebound pane to the server before the worktree catalog loads', () => {
    serverBindsRunPaneTo('host-pty-other')

    expect(
      resolveAutomationRunTarget({ ...pairedState, worktreesByRepo: {} }, pairedRun, AUTHORITY)
    ).toMatchObject({
      worktree: null,
      ownerEnvironmentId: null,
      paneRebound: true,
      viewState: { canOpen: false }
    })
  })

  it('finds the run pane in the mirror tab the server moved it to', () => {
    serverMovesRunPaneToAnotherTab()

    expect(resolveAutomationRunTarget(movedPairedState, pairedRun, AUTHORITY)).toMatchObject({
      terminalTarget: movedMirroredPane,
      paneRebound: false,
      viewState: { availability: 'terminal', canOpen: true }
    })
  })

  it('rejects a moved mirror pane the server has rebound to another PTY', () => {
    serverMovesRunPaneToAnotherTab('host-pty-other')

    expect(resolveAutomationRunTarget(movedPairedState, pairedRun, AUTHORITY)).toMatchObject({
      terminalTarget: null,
      paneRebound: true,
      viewState: { availability: 'workspace', canOpen: true }
    })
  })

  it('rejects a moved mirror pane rebound to another PTY with a new handle', () => {
    serverMovesRunPaneToAnotherTab('host-pty-other', 'term-2')

    expect(
      resolveAutomationRunTarget(movedPairedStateNewHandle, pairedRun, AUTHORITY)
    ).toMatchObject({
      terminalTarget: null,
      paneRebound: true,
      viewState: { availability: 'workspace', canOpen: true }
    })
  })

  it('does not pick a moved mirror when two mirror tabs match the run pane', () => {
    serverMovesRunPaneToAnotherTab()

    expect(
      resolveAutomationRunTarget(duplicateMovedPairedState, pairedRun, AUTHORITY)
    ).toMatchObject({
      terminalTarget: null,
      paneRebound: false,
      viewState: { availability: 'terminal', canOpen: true }
    })
  })
})
