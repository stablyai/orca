import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { WindowTitleStatusCoordinator } from '../../window/window-title-status-coordinator'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'

const HOST: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const REPO_A = 'repo-a'
const WS_1 = `${REPO_A}::/work/a1`
const WS_2 = `${REPO_A}::/work/a2`
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const ID_2 = workspaceIdentityOf(HOST, WS_2)

function makeRow(id: string): Worktree {
  return {
    id,
    repoId: REPO_A,
    hostId: HOST,
    path: id.split('::')[1] ?? '/work/a',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

function createHarness(options?: {
  rows?: Worktree[]
  failMoveForPty?: string
  waitForInitialRows?: () => Promise<void>
}) {
  const rows = options?.rows ?? [makeRow(WS_1), makeRow(WS_2)]
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  let broadcastCount = 0
  const ports: WindowOwnershipPorts = {
    windows: {
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => liveWindows.has(key),
      openWindow: (req) => {
        liveWindows.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => liveWindows.has(key),
      destroyWindow: (key) => void liveWindows.delete(key),
      closeWindow: (key) => void liveWindows.delete(key),
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {
        broadcastCount += 1
      },
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => ({ x: 100, y: 120, width: 900, height: 700 }),
      listRegisteredWindowKeys: () => [...liveWindows]
    },
    ptys: {
      movePtyToWindow: (ptyId) => ptyId !== options?.failMoveForPty,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: {
      publishOwnerChange: () => {}
    },
    persistence: {
      setWindowPayload: () => {},
      clearWindowPayload: () => {}
    },
    catalog: {
      getMembershipInput: () => ({ rows }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf(HOST, REPO_A)]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: (hostId, repoId) => hostId === HOST && repoId === REPO_A,
      findWorkspaceRow: (hostId, workspaceKey) => {
        const row = rows.find((r) => (r.hostId ?? HOST) === hostId && r.id === workspaceKey)
        return row
          ? { exists: true, isArchived: row.isArchived, instanceId: row.instanceId }
          : { exists: false, isArchived: false }
      },
      getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS_1 }),
      getMainActiveRepoId: () => REPO_A,
      ...(options?.waitForInitialRows ? { waitForInitialRows: options.waitForInitialRows } : {})
    }
  }
  return {
    service: new WindowOwnershipService(ports),
    liveWindows,
    getBroadcastCount: () => broadcastCount
  }
}

describe('WindowOwnershipService state-change notifications (persistence#10)', () => {
  it('fires onStateChanged once after commit applies so title status glyph moves off old window, and stays silent on rollback', async () => {
    const h = createHarness()
    const appliedTitles = new Map<string, string>()
    const titles = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => h.service.ownerOf(ws),
      listFullWindowKeys: () => [...h.liveWindows],
      getBaseTitle: (windowKey) => (windowKey === MAIN_WINDOW_KEY ? 'Orca' : `${windowKey} — Orca`),
      setWindowTitle: (windowKey, title) => {
        appliedTitles.set(windowKey, title)
      }
    })
    titles.recordPaneStatus('pane-1', ID_1, 'working')
    expect(appliedTitles.get(MAIN_WINDOW_KEY)).toBe('◌ Orca')

    const observedOwners: string[] = []
    h.service.onStateChanged(() => {
      observedOwners.push(h.service.ownerOf(ID_1))
      titles.invalidateBaseTitles()
    })

    const claimed = await h.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }

    expect(observedOwners).toEqual([claimed.windowKey])
    expect(appliedTitles.get(MAIN_WINDOW_KEY)).toBe('Orca')
    expect(appliedTitles.get(claimed.windowKey)).toBe(`◌ ${claimed.windowKey} — Orca`)

    // Rollback must keep provisional state private: no state-change or has-claims notification fires.
    const failing = createHarness({ failMoveForPty: 'pty-fail' })
    failing.service.bindPty('pty-fail', ID_1)
    let stateChanges = 0
    const hasClaimsEvents: boolean[] = []
    failing.service.onStateChanged(() => {
      stateChanges += 1
    })
    failing.service.setOnHasClaimsChanged((hasClaims) => {
      hasClaimsEvents.push(hasClaims)
    })

    const failed = await failing.service.claim(
      { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 },
      'new-window',
      { cause: 'user' }
    )
    expect(failed.ok).toBe(false)
    expect(stateChanges).toBe(0)
    expect(hasClaimsEvents).toEqual([])
  })

  it('notifies onStateChanged with applied owners on direct owner changes (new project workspace and restore membership refresh)', async () => {
    const rows = [makeRow(WS_1)]
    const h = createHarness({ rows })
    const claimed = await h.service.claim(
      { kind: 'project', hostId: HOST, repoId: REPO_A },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }

    const immediateOwners: string[] = []
    h.service.onStateChanged(() => {
      immediateOwners.push(h.service.ownerOf(ID_2))
    })
    rows.push(makeRow(WS_2))
    await h.service.reconcileCreatedWorktree(HOST, WS_2)
    expect(immediateOwners).toEqual([claimed.windowKey])

    const restoreRows: Worktree[] = []
    let resolveRows!: () => void
    const rowsLoaded = new Promise<void>((resolve) => {
      resolveRows = resolve
    })
    const restoreHarness = createHarness({
      rows: restoreRows,
      waitForInitialRows: () => rowsLoaded
    })
    const restoreOwners: string[] = []
    restoreHarness.service.onStateChanged(() => {
      restoreOwners.push(restoreHarness.service.ownerOf(ID_1))
    })

    const restoreRun = restoreHarness.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-project',
          kind: 'project',
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project', hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: REPO_A }
          }
        }
      ])
    )
    await restoreHarness.service.claimsReady
    restoreRows.push(makeRow(WS_1))
    resolveRows()
    await restoreRun
    expect(restoreOwners).toEqual([MAIN_WINDOW_KEY, 'win-project'])
  })

  it('does not publish duplicate notifications when restore membership refresh finds no owner or parent changes', async () => {
    let resolveRows!: () => void
    const rowsLoaded = new Promise<void>((resolve) => {
      resolveRows = resolve
    })
    // Rows are already loaded before beginRestore reserves claims, so refresh finds no diff.
    const h = createHarness({
      rows: [makeRow(WS_1)],
      waitForInitialRows: () => rowsLoaded
    })
    let stateChanges = 0
    h.service.onStateChanged(() => {
      stateChanges += 1
    })

    const restoreRun = h.service.beginRestore(
      Promise.resolve([
        {
          windowKey: 'win-project',
          kind: 'project',
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [{ kind: 'project', hostId: HOST, repoId: REPO_A }],
            view: { activeWorkspace: null, activeRepoId: REPO_A }
          }
        }
      ])
    )
    await h.service.claimsReady
    expect(stateChanges).toBe(1)
    expect(h.getBroadcastCount()).toBe(1)

    resolveRows()
    await restoreRun
    expect(stateChanges).toBe(1)
    expect(h.getBroadcastCount()).toBe(1)
  })
})
