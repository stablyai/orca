// F8 regression tests: worktrees:create and worktrees:adoptProvisionedRoot flush dirty project
// membership, return ownerWindowKey, and notify the creator when another window owns the workspace.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../../shared/worktree/types'

const mocks = vi.hoisted(() => ({
  createLocalWorktree: vi.fn(),
  adoptProvisionedRootSshCheckout: vi.fn(),
  notifyWorktreesChanged: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: vi.fn() }
}))

vi.mock('../worktree-remote', () => ({
  createLocalWorktree: mocks.createLocalWorktree,
  notifyWorktreesChanged: mocks.notifyWorktreesChanged
}))

vi.mock('../../../workspaces/catalog/provisioned-root-ssh-adoption', () => ({
  adoptProvisionedRootSshCheckout: mocks.adoptProvisionedRootSshCheckout
}))

vi.mock('../../../observability/instrumentation', () => ({
  addWorktreeCreatePhaseAttributes: vi.fn(),
  withWorktreeSpan: (_attrs: unknown, fn: (span: unknown) => unknown) => fn({})
}))

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../workspaces/creation/workspace-create-telemetry', () => ({
  beginWorkspaceCreateTelemetry: () => ({
    timing: { recordExecutionHost: vi.fn() },
    succeeded: vi.fn(),
    failed: vi.fn()
  })
}))
vi.mock('../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard', () => ({
  assertWslMoveRepoWritable: vi.fn()
}))
vi.mock('../../../plugins/hooks/workspace-create-plugin-hook', () => ({
  applyWorkspaceCreatePluginHook: async (args: unknown) => args
}))
vi.mock('../../../workspaces/creation/worktree-create-in-flight', () => ({
  withProjectWorktreeCreate: async (_repo: unknown, fn: () => Promise<unknown>) => fn()
}))
vi.mock('../../../workspaces/creation/worktree-create-execution-host-route', () => ({
  requireWorktreeCreateRoute: () => ({ kind: 'local' })
}))
vi.mock('../../../workspaces/catalog/local-worktree-scan-generation', () => ({
  getLocalWorktreeCatalogVersion: () => 1
}))
vi.mock('../../../runtime/workspaces/creation/created-worktree-approved-setup', () => ({
  runApprovedCreatedWorktreeSetup: vi.fn()
}))

import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import { setWindowOwnershipReader } from '../../../runtime/window-ownership/window-ownership-reader'
import { workspaceIdentityFor } from '../../../runtime/window-ownership/workspace-identity-resolution'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../../../window/app-window-registry'
import { registerWorktreeCreateHandlers } from './register-worktree-create-handlers'

type FakeWindow = EventEmitter & {
  id: number
  isDestroyed: () => boolean
  webContents: EventEmitter & {
    id: number
    isDestroyed: () => boolean
    send: (channel: string, ...args: unknown[]) => void
    sent: [string, ...unknown[]][]
  }
}

let nextWinId = 1

function makeWindow(kind: AppWindowKind, windowKey?: string): FakeWindow {
  const id = nextWinId++
  const sent: [string, ...unknown[]][] = []
  const wc = Object.assign(new EventEmitter(), {
    id: id * 10,
    isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => {
      sent.push([channel, ...args])
    },
    sent
  })
  const win = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    webContents: wc
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow implements the registry BrowserWindow surface.
  registerAppWindow(win as unknown as BrowserWindow, { kind, restore: 'none', windowKey })
  return win
}

function asDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only fields read by registerWorktreeCreateHandlers.
  return value as T
}

function makeWorktree(id: string, path: string): Worktree {
  return {
    id,
    repoId: 'repo-a',
    path,
    head: 'abc',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: LOCAL_EXECUTION_HOST_ID
  }
}

describe('REVIEW-55791 F8: worktrees:create and worktrees:adoptProvisionedRoot ownership reporting', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    setWindowOwnershipReader(null)
    mocks.createLocalWorktree.mockReset()
    mocks.adoptProvisionedRootSshCheckout.mockReset()
    mocks.notifyWorktreesChanged.mockReset()
  })

  afterEach(() => {
    setWindowOwnershipReader(null)
    resetAppWindowRegistryForTests()
  })

  async function setupProjectWindow() {
    const main = makeWindow('main')
    const rows: Worktree[] = [makeWorktree('repo-a::/ws-initial', '/ws-initial')]
    const live = new Set<string>([MAIN_WINDOW_KEY])
    const ownership = new WindowOwnershipService({
      windows: {
        isLive: (key) => live.has(key),
        isReady: (key) => live.has(key),
        openWindow: (req) => {
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async () => true,
        destroyWindow: () => {},
        closeWindow: () => {},
        focusWindow: () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...live]
      },
      catalog: {
        getMembershipInput: () => ({ rows }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set(),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: (_hostId, repoId) => repoId === 'repo-a',
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })
    setWindowOwnershipReader(ownership)

    const claimed = await ownership.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    const projectWindowKey = claimed.ok ? claimed.windowKey : ''
    const projectWin = makeWindow('project', projectWindowKey)

    const repo = {
      id: 'repo-a',
      displayName: 'Repo A',
      path: '/repos/a',
      kind: 'git' as const,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    const handlers = new Map<
      string,
      (event: IpcMainInvokeEvent, args: unknown) => Promise<unknown>
    >()
    registerWorktreeCreateHandlers(
      {
        mainWindow: asDouble<BrowserWindow>(main),
        store: asDouble<Store>({
          getRepo: (id: string) => (id === 'repo-a' ? repo : undefined),
          getRepos: () => [repo]
        }),
        runtime: asDouble<OrcaRuntimeService>({
          windowOwnership: ownership,
          resolveWorkspaceIdentity: (worktreeId: string, hostId?: ExecutionHostId | null) =>
            workspaceIdentityFor(worktreeId, hostId)
        }),
        detectedWorktreeCancellations: asDouble({}),
        worktreeRemovalsInFlight: new Map()
      },
      {
        handle: (channel, listener) => {
          handlers.set(
            channel,
            asDouble<(e: IpcMainInvokeEvent, a: unknown) => Promise<unknown>>(listener)
          )
        }
      }
    )

    return { main, projectWin, projectWindowKey, rows, ownership, handlers }
  }

  it('F8. worktrees:create flushes dirty project placement, returns ownerWindowKey, and notifies a non-owner creator', async () => {
    const { main, projectWin, projectWindowKey, rows, ownership, handlers } =
      await setupProjectWindow()

    const createdFromMain = makeWorktree('repo-a::/ws-from-main', '/ws-from-main')
    mocks.createLocalWorktree.mockImplementationOnce(async () => {
      rows.push(createdFromMain)
      ownership.scheduleMembershipReconcile()
      return { worktree: createdFromMain }
    })

    const createHandler = handlers.get('worktrees:create')!
    const fromMainResult = await createHandler(
      asDouble<IpcMainInvokeEvent>({ sender: asDouble<WebContents>(main.webContents) }),
      { repoId: 'repo-a', name: 'ws-from-main' }
    )

    expect(fromMainResult).toMatchObject({ ownerWindowKey: projectWindowKey })
    expect(main.webContents.sent).toContainEqual([
      OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
      {
        workspace: workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, createdFromMain.id),
        windowKey: projectWindowKey
      }
    ])

    // Creating from the owning project window itself returns its key without a createdElsewhere notice.
    const createdFromOwner = makeWorktree('repo-a::/ws-from-owner', '/ws-from-owner')
    mocks.createLocalWorktree.mockImplementationOnce(async () => {
      rows.push(createdFromOwner)
      ownership.scheduleMembershipReconcile()
      return { worktree: createdFromOwner }
    })
    const fromOwnerResult = await createHandler(
      asDouble<IpcMainInvokeEvent>({ sender: asDouble<WebContents>(projectWin.webContents) }),
      { repoId: 'repo-a', name: 'ws-from-owner' }
    )
    expect(fromOwnerResult).toMatchObject({ ownerWindowKey: projectWindowKey })
    expect(
      projectWin.webContents.sent.filter(([ch]) => ch === OWNERSHIP_CREATED_ELSEWHERE_CHANNEL)
    ).toEqual([])
  })

  it('F8. worktrees:adoptProvisionedRoot returns ownerWindowKey and notifies a non-owner creator', async () => {
    const { main, projectWindowKey, rows, ownership, handlers } = await setupProjectWindow()

    const adopted = makeWorktree('repo-a::/ws-adopted', '/ws-adopted')
    mocks.adoptProvisionedRootSshCheckout.mockImplementationOnce(async () => {
      rows.push(adopted)
      ownership.scheduleMembershipReconcile()
      return { worktree: adopted }
    })

    const adoptHandler = handlers.get('worktrees:adoptProvisionedRoot')!
    const result = await adoptHandler(
      asDouble<IpcMainInvokeEvent>({ sender: asDouble<WebContents>(main.webContents) }),
      { repoId: 'repo-a', executionHostId: LOCAL_EXECUTION_HOST_ID, rootPath: '/ws-adopted' }
    )

    expect(result).toMatchObject({ ownerWindowKey: projectWindowKey })
    expect(main.webContents.sent).toContainEqual([
      OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
      {
        workspace: workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, adopted.id),
        windowKey: projectWindowKey
      }
    ])
  })

  it('routes a worktree created from a workspace window into that workspace window so it becomes a group', async () => {
    const main = makeWindow('main')
    const initialWs = makeWorktree('repo-a::/ws-initial', '/ws-initial')
    const rows: Worktree[] = [initialWs]
    const live = new Set<string>([MAIN_WINDOW_KEY])
    const ownership = new WindowOwnershipService({
      windows: {
        isLive: (key) => live.has(key),
        isReady: (key) => live.has(key),
        openWindow: (req) => {
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async () => true,
        destroyWindow: () => {},
        closeWindow: () => {},
        focusWindow: () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...live]
      },
      catalog: {
        getMembershipInput: () => ({ rows }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set(),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: (_hostId, repoId) => repoId === 'repo-a',
        findWorkspaceRow: (_hostId, wsKey) => {
          const found = rows.find((r) => r.id === wsKey)
          return found
            ? { exists: true, isArchived: false, instanceId: found.instanceId }
            : { exists: false, isArchived: false }
        },
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      }
    })
    setWindowOwnershipReader(ownership)

    const claimed = await ownership.claim(
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: initialWs.id },
      'new-window',
      { cause: 'user' }
    )
    expect(claimed.ok).toBe(true)
    const wsWindowKey = claimed.ok ? claimed.windowKey : ''
    const wsWin = makeWindow('workspace', wsWindowKey)

    const repo = {
      id: 'repo-a',
      displayName: 'Repo A',
      path: '/repos/a',
      kind: 'git' as const,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    const handlers = new Map<
      string,
      (event: IpcMainInvokeEvent, args: unknown) => Promise<unknown>
    >()
    registerWorktreeCreateHandlers(
      {
        mainWindow: asDouble<BrowserWindow>(main),
        store: asDouble<Store>({
          getRepo: (id: string) => (id === 'repo-a' ? repo : undefined),
          getRepos: () => [repo]
        }),
        runtime: asDouble<OrcaRuntimeService>({
          windowOwnership: ownership,
          noteWorkspaceCreated: async (wt: Worktree) => {
            if (!rows.some((r) => r.id === wt.id)) {
              rows.push(wt)
            }
            await ownership.reconcileCreatedWorktree(LOCAL_EXECUTION_HOST_ID, wt.id, wt.instanceId)
          },
          resolveWorkspaceIdentity: (worktreeId: string, hostId?: ExecutionHostId | null) =>
            workspaceIdentityFor(worktreeId, hostId)
        }),
        detectedWorktreeCancellations: asDouble({}),
        worktreeRemovalsInFlight: new Map()
      },
      {
        handle: (channel, listener) => {
          handlers.set(
            channel,
            asDouble<(e: IpcMainInvokeEvent, a: unknown) => Promise<unknown>>(listener)
          )
        }
      }
    )

    const createdInWsWindow = makeWorktree('repo-a::/ws-joined', '/ws-joined')
    mocks.createLocalWorktree.mockImplementationOnce(async () => ({ worktree: createdInWsWindow }))

    const createHandler = handlers.get('worktrees:create')!
    const result = await createHandler(
      asDouble<IpcMainInvokeEvent>({ sender: asDouble<WebContents>(wsWin.webContents) }),
      { repoId: 'repo-a', name: 'ws-joined' }
    )

    expect(result).toMatchObject({ ownerWindowKey: wsWindowKey })
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, initialWs.id))).toBe(
      wsWindowKey
    )
    expect(
      ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, createdInWsWindow.id))
    ).toBe(wsWindowKey)
    expect(
      wsWin.webContents.sent.filter(([ch]) => ch === OWNERSHIP_CREATED_ELSEWHERE_CHANNEL)
    ).toEqual([])

    // If claiming into the sender workspace window throws, create still succeeds and reports main as owner.
    const createdWhenClaimThrows = makeWorktree('repo-a::/ws-claim-throws', '/ws-claim-throws')
    mocks.createLocalWorktree.mockImplementationOnce(async () => ({
      worktree: createdWhenClaimThrows
    }))
    const claimSpy = vi.spyOn(ownership, 'claim').mockRejectedValueOnce(new Error('quiesce boom'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const fallbackResult = await createHandler(
        asDouble<IpcMainInvokeEvent>({ sender: asDouble<WebContents>(wsWin.webContents) }),
        { repoId: 'repo-a', name: 'ws-claim-throws' }
      )
      expect(fallbackResult).toMatchObject({
        worktree: createdWhenClaimThrows,
        ownerWindowKey: MAIN_WINDOW_KEY
      })
      expect(wsWin.webContents.sent).toContainEqual([
        OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
        {
          workspace: workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, createdWhenClaimThrows.id),
          windowKey: MAIN_WINDOW_KEY
        }
      ])
    } finally {
      claimSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
