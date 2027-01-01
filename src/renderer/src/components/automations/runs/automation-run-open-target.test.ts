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
const MIRRORED_TAB = 'web-terminal-host-tab'
const MIRRORED_PTY = 'remote:env-1@@term-1'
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
})
