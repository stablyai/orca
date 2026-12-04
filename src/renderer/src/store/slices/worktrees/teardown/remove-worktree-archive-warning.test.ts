import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { confirmScriptContent } from '@/runtime/repo-hooks/hook-script-confirmation'

const { toastWarningSpy, callRuntimeRpcMock, supportsCapabilityMock } = vi.hoisted(() => ({
  toastWarningSpy: vi.fn(),
  callRuntimeRpcMock: vi.fn(),
  supportsCapabilityMock: vi.fn(async () => true)
}))

vi.mock('sonner', () => ({
  toast: {
    warning: toastWarningSpy,
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn()
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: callRuntimeRpcMock
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: supportsCapabilityMock
}))

const REPO_ID = 'repo-1'
const WORKTREE_PATH = '/tmp/repo-1-feature'
const WORKTREE_ID = `${REPO_ID}::${WORKTREE_PATH}`

function setupStore(options: {
  repoOverrides?: Partial<Repo>
  trustedOrcaHooks?: PersistedTrustedOrcaHooks
  hooksCheckResult?:
    | {
        status: 'ok'
        hasHooks: boolean
        hooks: { scripts: { archive?: string } } | null
        mayNeedUpdate: boolean
      }
    | { status: 'error'; hasHooks: boolean; hooks: null; mayNeedUpdate: boolean }
  removeResult?: RemoveWorktreeResult
  onTrustModal?: (resolve: (decision: 'run' | 'trust' | 'skip') => void) => void
}) {
  const removeSpy = vi.fn(async () => options.removeResult ?? {})
  const hooksCheckResult = options.hooksCheckResult ?? {
    status: 'ok' as const,
    hasHooks: false,
    hooks: null,
    mayNeedUpdate: false
  }
  const openSettingsPage = vi.fn()
  const openSettingsTarget = vi.fn()
  const setSettingsSearchQuery = vi.fn()

  Object.defineProperty(globalThis, 'window', {
    value: {
      api: {
        worktrees: {
          remove: removeSpy
        },
        hooks: {
          check: vi.fn(async () => hooksCheckResult)
        },
        ephemeralVm: {
          listRuntimes: vi.fn().mockResolvedValue([])
        }
      }
    },
    configurable: true,
    writable: true
  })

  const store = createTestStore()
  const originalOpenModal = store.getState().openModal
  const openModal = vi.fn(
    (modal: Parameters<typeof originalOpenModal>[0], data?: Record<string, unknown>) => {
      originalOpenModal(modal, data)
      const onResolve = data?.onResolve
      if (modal === 'confirm-orca-yaml-hooks' && typeof onResolve === 'function') {
        const resolve = (decision: 'run' | 'trust' | 'skip') => {
          onResolve(decision)
        }
        if (options.onTrustModal) {
          options.onTrustModal(resolve)
        } else {
          resolve('skip')
        }
      }
    }
  )

  seedStore(store, {
    repos: [
      {
        id: REPO_ID,
        path: '/tmp/repo-1',
        displayName: 'repo-1',
        badgeColor: '#000',
        addedAt: 0,
        ...options.repoOverrides
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          head: 'abc123',
          branch: 'refs/heads/feature',
          isBare: false,
          isMainWorktree: false,
          displayName: 'feature',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          hostId: 'local' as const
        }
      ]
    },
    trustedOrcaHooks: options.trustedOrcaHooks ?? {},
    openModal,
    openSettingsPage,
    openSettingsTarget,
    setSettingsSearchQuery,
    deleteManagedBrowserSessionProfile: vi.fn().mockResolvedValue(undefined),
    shutdownWorktreeBrowsers: vi.fn().mockResolvedValue(undefined),
    shutdownWorktreeTerminals: vi.fn().mockResolvedValue(undefined)
  })

  return { store, removeSpy, openSettingsPage, openSettingsTarget, setSettingsSearchQuery }
}

describe('removeWorktree archive hook warning', () => {
  beforeEach(() => {
    toastWarningSpy.mockClear()
    callRuntimeRpcMock.mockReset()
    supportsCapabilityMock.mockReset()
    supportsCapabilityMock.mockResolvedValue(true)
    vi.clearAllMocks()
  })

  it('shows no warning when an approved archive script runs and succeeds', async () => {
    const { store, removeSpy } = setupStore({
      repoOverrides: {
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: 'sh scripts/orca-archive.sh' }
        }
      },
      trustedOrcaHooks: { [REPO_ID]: { all: { approvedAt: 1 } } },
      removeResult: {}
    })

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result).toEqual({ ok: true })
    expect(removeSpy).toHaveBeenCalledWith(expect.objectContaining({ skipArchive: false }))
    expect(toastWarningSpy).not.toHaveBeenCalled()
  })

  it('warns with reason and settings action when an unapproved archive script is declined', async () => {
    const { store, removeSpy, openSettingsPage, openSettingsTarget, setSettingsSearchQuery } =
      setupStore({
        repoOverrides: {
          hookSettings: {
            mode: 'auto',
            commandSourcePolicy: 'shared-only',
            scripts: { setup: '', archive: '' }
          }
        },
        hooksCheckResult: {
          status: 'ok',
          hasHooks: true,
          hooks: { scripts: { archive: 'sh scripts/orca-archive.sh' } },
          mayNeedUpdate: false
        },
        removeResult: { archiveHookSkipped: { reason: 'skipped' } },
        onTrustModal: (resolve) => resolve('skip')
      })

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result).toEqual({ ok: true })
    expect(removeSpy).toHaveBeenCalledWith(expect.objectContaining({ skipArchive: true }))
    expect(toastWarningSpy).toHaveBeenCalledTimes(1)
    expect(toastWarningSpy).toHaveBeenCalledWith(
      "Archive script didn't run: orca.yaml hasn't been approved.",
      expect.objectContaining({
        duration: 15_000,
        description:
          'Review it in Project Settings › Hooks, or run the archive script manually from the repository.',
        action: expect.objectContaining({ label: 'Project settings' })
      })
    )

    const toastOptions: unknown = toastWarningSpy.mock.calls[0]?.[1]
    if (
      toastOptions &&
      typeof toastOptions === 'object' &&
      'action' in toastOptions &&
      toastOptions.action &&
      typeof toastOptions.action === 'object' &&
      'onClick' in toastOptions.action &&
      typeof toastOptions.action.onClick === 'function'
    ) {
      toastOptions.action.onClick()
    }
    expect(setSettingsSearchQuery).toHaveBeenCalledWith('')
    expect(openSettingsTarget).toHaveBeenCalledWith({
      pane: 'repo',
      repoId: REPO_ID,
      hostId: 'local',
      sectionId: `repo-${REPO_ID}-local-commands`
    })
    expect(openSettingsPage).toHaveBeenCalledTimes(1)
  })

  it('warns when a failed archive script is waived (both failed-to-start and non-zero exit)', async () => {
    const failedToStart = setupStore({
      trustedOrcaHooks: { [REPO_ID]: { all: { approvedAt: 1 } } },
      removeResult: {
        archiveHookOverride: {
          worktreePath: WORKTREE_PATH,
          outcome: 'unverifiable',
          output: 'spawn ENOENT',
          overridden: true
        }
      }
    })

    await failedToStart.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false, {
        allowFailedArchiveHook: true
      })

    expect(toastWarningSpy).toHaveBeenCalledWith(
      "Archive script didn't run: it failed to start or finish before deletion.",
      expect.objectContaining({
        description:
          'Run the archive script manually from the repository, or check Project Settings › Hooks.'
      })
    )

    toastWarningSpy.mockClear()

    const exitedNonZero = setupStore({
      trustedOrcaHooks: { [REPO_ID]: { all: { approvedAt: 1 } } },
      removeResult: {
        archiveHookOverride: {
          worktreePath: WORKTREE_PATH,
          outcome: 'exited',
          exitCode: 7,
          output: 'boom',
          overridden: true
        }
      }
    })

    await exitedNonZero.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false, {
        allowFailedArchiveHook: true
      })

    expect(toastWarningSpy).toHaveBeenCalledWith(
      'Archive script failed (exit 7) before deletion.',
      expect.objectContaining({
        description:
          'Deletion continued anyway. Run the archive script manually from the repository, or check Project Settings › Hooks.'
      })
    )
  })

  it('warns when trust inspection fails on a repo with an archive script, and stays silent when no archive script exists', async () => {
    const withArchive = setupStore({
      hooksCheckResult: { status: 'error', hasHooks: false, hooks: null, mayNeedUpdate: false },
      removeResult: { archiveHookSkipped: { reason: 'skipped' } }
    })

    await withArchive.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(toastWarningSpy).toHaveBeenCalledWith(
      "Archive script didn't run: Orca couldn't verify orca.yaml trust before deletion.",
      expect.objectContaining({
        description:
          'Run the archive script manually from the repository, or check Project Settings › Hooks.'
      })
    )

    toastWarningSpy.mockClear()

    const withoutArchive = setupStore({
      hooksCheckResult: { status: 'error', hasHooks: false, hooks: null, mayNeedUpdate: false },
      removeResult: {}
    })

    await withoutArchive.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(toastWarningSpy).not.toHaveBeenCalled()
  })

  it('does not warn on disabled local archive text when commandSourcePolicy is shared-only and host reports no archive hook', async () => {
    const { store } = setupStore({
      repoOverrides: {
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: 'echo stale-local-script' }
        }
      },
      hooksCheckResult: { status: 'error', hasHooks: false, hooks: null, mayNeedUpdate: false },
      removeResult: {}
    })

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result).toEqual({ ok: true })
    expect(toastWarningSpy).not.toHaveBeenCalled()
  })

  it('does not warn when a declined caller joins a removal whose archive hook already ran', async () => {
    const { store } = setupStore({
      repoOverrides: {
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: '' }
        }
      },
      hooksCheckResult: {
        status: 'ok',
        hasHooks: true,
        hooks: { scripts: { archive: 'sh scripts/orca-archive.sh' } },
        mayNeedUpdate: false
      },
      removeResult: { archiveHookRan: true },
      onTrustModal: (resolve) => resolve('skip')
    })

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result).toEqual({ ok: true })
    expect(toastWarningSpy).not.toHaveBeenCalled()
  })

  it('warns when local folder workspace deletion finishes with a waived archive hook failure', async () => {
    const folderWorkspaceId = 'fw-1'
    const groupId = 'group-1'
    const deleteFolderWorkspaceIpc = vi.fn(async () => ({
      deleted: true,
      archiveHookOverride: {
        worktreePath: '/tmp/group-root',
        outcome: 'exited' as const,
        exitCode: 9,
        output: 'failed cleanup',
        overridden: true as const
      }
    }))

    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          folderWorkspaces: {
            delete: deleteFolderWorkspaceIpc
          },
          projectGroups: {
            checkHooks: vi.fn(async () => ({
              status: 'ok',
              hasHooks: false,
              hooks: null,
              mayNeedUpdate: false
            }))
          }
        }
      },
      configurable: true,
      writable: true
    })

    const store = createTestStore()
    seedStore(store, {
      projectGroups: [
        {
          id: groupId,
          name: 'group-1',
          parentPath: '/tmp/group-root',
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0,
          hookSettings: {
            mode: 'auto',
            scripts: { setup: '', archive: 'exit 9' }
          }
        }
      ],
      folderWorkspaces: [
        {
          id: folderWorkspaceId,
          projectGroupId: groupId,
          name: 'workspace-1',
          folderPath: '/tmp/group-root',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      shutdownWorktreeBrowsers: vi.fn().mockResolvedValue(undefined),
      deleteManagedBrowserSessionProfile: vi.fn().mockResolvedValue(undefined),
      purgeWorktreeTerminalState: vi.fn()
    })

    const deleted = await store.getState().deleteFolderWorkspace(folderWorkspaceId, {
      executionHostId: 'local',
      allowFailedArchiveHook: true
    })

    expect(deleted).toBe(true)
    expect(deleteFolderWorkspaceIpc).toHaveBeenCalledWith({
      folderWorkspaceId,
      runHooks: true,
      allowFailedArchiveHook: true
    })
    expect(toastWarningSpy).toHaveBeenCalledWith(
      'Archive script failed (exit 9) before deletion.',
      expect.objectContaining({
        description:
          'Deletion continued anyway. Run the archive script manually from the repository, or check Project Settings › Hooks.'
      })
    )
  })

  it('warns without blocking deletion cleanup when an older paired folder-workspace host deletes a group with a shared-only orca.yaml archive script', async () => {
    const folderWorkspaceId = 'fw-remote-old'
    const groupId = 'group-remote-old'
    const envId = 'env-older-host'
    const hostId = `runtime:${envId}` as const

    let resolveCheckHooks!: (value: unknown) => void
    const checkHooksPending = new Promise((resolve) => {
      resolveCheckHooks = resolve
    })

    supportsCapabilityMock.mockResolvedValue(false)
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'folderWorkspace.delete') {
        return { deleted: true }
      }
      if (method === 'projectGroup.checkHooks') {
        return checkHooksPending
      }
      throw new Error(`Unexpected RPC ${method}`)
    })

    const store = createTestStore()
    seedStore(store, {
      projectGroups: [
        {
          id: groupId,
          name: 'group-remote-old',
          parentPath: '/srv/group-root',
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0,
          executionHostId: hostId
        }
      ],
      folderWorkspaces: [
        {
          id: folderWorkspaceId,
          projectGroupId: groupId,
          name: 'workspace-remote',
          folderPath: '/srv/group-root',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0,
          executionHostId: hostId
        }
      ],
      shutdownWorktreeBrowsers: vi.fn().mockResolvedValue(undefined),
      deleteManagedBrowserSessionProfile: vi.fn().mockResolvedValue(undefined),
      purgeWorktreeTerminalState: vi.fn()
    })

    // Deletion and local cleanup must complete immediately even while checkHooks stays unresolved.
    const deleted = await store.getState().deleteFolderWorkspace(folderWorkspaceId, {
      executionHostId: hostId
    })

    expect(deleted).toBe(true)
    expect(store.getState().folderWorkspaces).toEqual([])
    expect(toastWarningSpy).not.toHaveBeenCalled()
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'environment', environmentId: envId }),
      'projectGroup.checkHooks',
      { groupId, background: true },
      expect.any(Object)
    )

    resolveCheckHooks({
      status: 'ok',
      hasHooks: true,
      hooks: { scripts: { archive: 'echo shared-archive-cleanup' } },
      mayNeedUpdate: false,
      setupRunPolicy: 'run-by-default',
      setupConfig: null
    })

    await vi.waitFor(() => {
      expect(toastWarningSpy).toHaveBeenCalledWith(
        "Archive script didn't run: the workspace host needs an update to run archive scripts.",
        expect.objectContaining({
          description:
            'Update Orca on the workspace host, or run the archive script manually from the repository.'
        })
      )
    })
  })

  it('preserves skipReason cancelled when the abort signal fires after the trust prompt opens', async () => {
    const controller = new AbortController()
    const store = createTestStore()
    const closeModal = vi.fn()
    const openModal = vi.fn(() => {
      controller.abort()
    })
    seedStore(store, {
      repos: [
        {
          id: REPO_ID,
          path: '/tmp/repo-1',
          displayName: 'repo-1',
          badgeColor: '#000',
          addedAt: 0
        }
      ],
      trustedOrcaHooks: {},
      openModal,
      closeModal
    })

    const approval = await confirmScriptContent(
      store.getState(),
      REPO_ID,
      'archive',
      'sh scripts/orca-archive.sh',
      'local',
      () => controller.signal.aborted,
      controller.signal
    )

    expect(approval).toEqual({
      decision: 'skip',
      skipReason: 'cancelled',
      hasSharedScript: true
    })
    expect(closeModal).toHaveBeenCalledTimes(1)
  })
})
