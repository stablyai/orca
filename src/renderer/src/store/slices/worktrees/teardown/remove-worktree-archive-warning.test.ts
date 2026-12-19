import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { requestSettingsOrcaYamlApproval } from '@/components/settings/repository/hooks/OrcaYamlApprovalRow'
import {
  confirmScriptContent,
  isDesktopHookRepoTrusted
} from '@/runtime/repo-hooks/hook-script-confirmation'
import { reviewOrcaYamlApproval } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import {
  hasEffectiveLocalArchiveScript,
  prepareWorktreeArchiveHookRemoval,
  resolveArchiveHookWarningCopy,
  type ArchiveHookWarningInput
} from './archive-hook-warning-toast'

type ToastWarningOptions = {
  description?: string
  action?: { label: string; onClick: () => void }
  cancel?: { label: string; onClick: () => void }
}

const { toastWarningSpy, toastErrorSpy, callRuntimeRpcMock, supportsCapabilityMock } = vi.hoisted(
  () => ({
    toastWarningSpy: vi.fn<(message: string, opts?: ToastWarningOptions) => void>(),
    toastErrorSpy: vi.fn<(message: string, opts?: { description?: string }) => void>(),
    callRuntimeRpcMock: vi.fn(),
    supportsCapabilityMock: vi.fn(async () => true)
  })
)

vi.mock('sonner', () => ({ toast: { warning: toastWarningSpy, error: toastErrorSpy } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: callRuntimeRpcMock }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: supportsCapabilityMock
}))

const warnMsg = (
  archiveApproval: ArchiveHookWarningInput['archiveApproval'],
  removalResult: ArchiveHookWarningInput['removalResult'],
  extra?: Partial<Omit<ArchiveHookWarningInput, 'onOpenProjectHooks'>>
) =>
  resolveArchiveHookWarningCopy({
    forgetLocalOnly: false,
    archiveApproval,
    removalResult,
    ...extra
  })?.message ?? null

describe('archive hook warning state machine', () => {
  beforeEach(() => {
    toastWarningSpy.mockClear()
    toastErrorSpy.mockClear()
    callRuntimeRpcMock.mockReset()
    supportsCapabilityMock.mockReset().mockResolvedValue(true)
  })

  it('resolves warning copy and suppression invariants across all archive-hook outcomes', () => {
    const scripts = { setup: '', archive: 'echo ok' }
    const sharedOnly = { mode: 'auto', commandSourcePolicy: 'shared-only', scripts } as const
    expect(hasEffectiveLocalArchiveScript(sharedOnly)).toBe(false)
    expect(hasEffectiveLocalArchiveScript({ mode: 'auto', scripts })).toBe(true)
    const declined = { decision: 'skip', skipReason: 'declined', hasSharedScript: true } as const
    const inspectErr = { decision: 'skip', skipReason: 'inspection-failed' } as const
    const cancelled = { decision: 'skip', skipReason: 'cancelled', hasSharedScript: true } as const
    const run = { decision: 'run' } as const
    const skip = (reason: 'skipped' | 'checkout-missing' | 'not-attempted') => ({
      archiveHookSkipped: { reason }
    })
    const baseOv = { worktreePath: '/tmp/wt', output: 'err', overridden: true as const }
    const unv = { archiveHookOverride: { ...baseOv, outcome: 'unverifiable' as const } }
    const exit7 = { archiveHookOverride: { ...baseOv, outcome: 'exited' as const, exitCode: 7 } }
    expect([
      warnMsg(declined, skip('skipped'), { forgetLocalOnly: true }),
      warnMsg(declined, { archiveHookRan: true }),
      warnMsg(inspectErr, {}),
      warnMsg(declined, skip('skipped')),
      warnMsg(run, unv),
      warnMsg(run, exit7),
      warnMsg(run, skip('checkout-missing')),
      warnMsg(inspectErr, skip('skipped')),
      warnMsg(cancelled, skip('skipped')),
      warnMsg(run, skip('not-attempted')),
      warnMsg(run, skip('skipped'), { hostUnsupported: true })
    ]).toEqual([
      null,
      null,
      null,
      "Archive script didn't run: orca.yaml hasn't been approved.",
      "Archive script didn't run: it failed to start or finish before deletion.",
      'Archive script failed (exit 7) before deletion.',
      "Archive script didn't run: the worktree checkout was already missing.",
      "Archive script didn't run: Quibo couldn't verify orca.yaml trust before deletion.",
      "Archive script didn't run: hook approval wasn't finished before deletion.",
      "Archive script didn't run: it wasn't attempted during deletion.",
      "Archive script didn't run: the workspace host needs an update to run archive scripts."
    ])
  })

  it('completes folder deletion cleanup before detached older-host checkHooks probe warns', async () => {
    const hostId = 'runtime:env-old' as const
    const { promise: pendingCheck, resolve: resolveCheck } = Promise.withResolvers<unknown>()
    supportsCapabilityMock.mockResolvedValue(false)
    callRuntimeRpcMock.mockImplementation(async (_t: unknown, method: string) =>
      method === 'folderWorkspace.delete' ? { deleted: true } : pendingCheck
    )
    const store = createTestStore()
    const noopAsync = vi.fn().mockResolvedValue(undefined)
    seedStore(store, {
      projectGroups: [{ ...makeProjectGroup(), executionHostId: hostId }],
      folderWorkspaces: [makeFolderWorkspace({ id: 'fw-old', executionHostId: hostId })],
      shutdownWorktreeBrowsers: noopAsync,
      deleteManagedBrowserSessionProfile: noopAsync,
      purgeWorktreeTerminalState: vi.fn()
    })

    const ok = await store.getState().deleteFolderWorkspace('fw-old', { executionHostId: hostId })
    expect([ok, store.getState().folderWorkspaces]).toEqual([true, []])
    expect(toastWarningSpy).not.toHaveBeenCalled()
    const hooks = { scripts: { archive: 'sh a.sh' } }
    resolveCheck({ status: 'ok', hasHooks: true, hooks, mayNeedUpdate: false })
    const expected =
      "Archive script didn't run: the workspace host needs an update to run archive scripts."
    await vi.waitFor(() =>
      expect(toastWarningSpy).toHaveBeenCalledWith(expected, expect.any(Object))
    )
  })

  it('preserves skipReason cancelled when aborted after the trust prompt opens', async () => {
    const ac = new AbortController()
    const store = createTestStore()
    const closeModal = vi.fn()
    seedStore(store, {
      repos: [TEST_REPO],
      trustedOrcaHooks: {},
      openModal: vi.fn(() => ac.abort()),
      closeModal
    })
    const { signal } = ac
    const res = await confirmScriptContent(
      store.getState(),
      TEST_REPO.id,
      'archive',
      'sh a.sh',
      'local',
      () => signal.aborted,
      signal
    )
    expect(res).toEqual({ decision: 'skip', skipReason: 'cancelled', hasSharedScript: true })
    expect(closeModal).toHaveBeenCalledTimes(1)
  })

  it('approves from the declined delete toast, revokes, and approves again from settings', async () => {
    const checkHooks = vi.fn().mockResolvedValue({
      status: 'ok',
      hasHooks: true,
      hooks: { scripts: { setup: 'pnpm install', archive: 'sh a.sh' } },
      mayNeedUpdate: false
    })
    vi.stubGlobal('window', {
      api: {
        hooks: { check: checkHooks },
        ui: { set: vi.fn().mockResolvedValue(undefined) }
      }
    })
    try {
      const store = createTestStore()
      const decisions: ('skip' | 'trust')[] = ['skip', 'trust', 'skip', 'trust']
      const modalCalls: Record<string, unknown>[] = []
      const openModal = vi.fn((_kind: string, data?: Record<string, unknown>) => {
        if (!data) {
          return
        }
        modalCalls.push(data)
        const decision = decisions.shift() ?? 'skip'
        if (decision === 'trust' && typeof data.repoId === 'string') {
          store.getState().markOrcaHookRepoAlwaysTrusted(data.repoId)
        }
        if (typeof data.onResolve === 'function') {
          data.onResolve(decision)
        }
      })
      seedStore(store, {
        repos: [TEST_REPO],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })

      // (a) Decline during delete -> warning toast offers "Review & approve" + "Project settings".
      const first = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(first.skipArchive).toBe(true)
      expect(first.warn({ archiveHookSkipped: { reason: 'skipped' } })).toBe(true)
      const lastToastCall = toastWarningSpy.mock.calls.at(-1)
      expect(lastToastCall?.[0]).toBe("Archive script didn't run: orca.yaml hasn't been approved.")
      const toastOpts = lastToastCall?.[1]
      expect(toastOpts?.description).toBe('Or run the archive script manually from the repository.')
      expect(toastOpts?.action?.label).toBe('Review & approve')
      expect(toastOpts?.cancel?.label).toBe('Project settings')

      // Approving from the toast opens the deleted-archive review dialog and grants repo-wide trust.
      toastOpts?.action?.onClick()
      await vi.waitFor(() => expect(modalCalls).toHaveLength(2))
      expect(modalCalls[1]).toMatchObject({
        repoId: TEST_REPO.id,
        scriptKind: 'archive',
        skippedSetupReview: 'deleted-archive'
      })
      expect(isDesktopHookRepoTrusted(store.getState(), TEST_REPO.id, 'workspace', 'archive')).toBe(
        true
      )

      toastWarningSpy.mockClear()
      const afterToastApprove = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(afterToastApprove.skipArchive).toBe(false)
      expect(modalCalls).toHaveLength(2)
      expect(afterToastApprove.warn({ archiveHookRan: true })).toBe(false)
      expect(toastWarningSpy).not.toHaveBeenCalled()

      // (b) Revoke clears trust -> next delete prompts again.
      store.getState().clearOrcaHookTrustForRepo(TEST_REPO.id)
      expect(isDesktopHookRepoTrusted(store.getState(), TEST_REPO.id, 'workspace', 'archive')).toBe(
        false
      )
      const afterRevoke = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(afterRevoke.skipArchive).toBe(true)
      expect(modalCalls).toHaveLength(3)

      // (c) Settings Approve sets the same trust and next delete runs without prompting.
      const settingsApproval = await reviewOrcaYamlApproval(
        store.getState,
        TEST_REPO.id,
        'setup',
        'local',
        'settings'
      )
      expect(settingsApproval.decision).toBe('run')
      expect(modalCalls[3]).toMatchObject({
        repoId: TEST_REPO.id,
        scriptKind: 'setup',
        skippedSetupReview: 'settings'
      })
      expect(isDesktopHookRepoTrusted(store.getState(), TEST_REPO.id, 'workspace', 'archive')).toBe(
        true
      )
      const afterSettingsApprove = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(afterSettingsApprove.skipArchive).toBe(false)
      expect(modalCalls).toHaveLength(4)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('fails closed when the reviewed repo owner disappears while orca.yaml read is pending', async () => {
    const { promise: checkStarted, resolve: markCheckStarted } = Promise.withResolvers<void>()
    const { promise: pendingCheck, resolve: resolveCheck } = Promise.withResolvers<unknown>()
    const checkHooks = vi.fn(() => {
      markCheckStarted()
      return pendingCheck
    })
    vi.stubGlobal('window', {
      api: { hooks: { check: checkHooks } }
    })
    try {
      const store = createTestStore()
      const openModal = vi.fn()
      const hostARepo = { ...TEST_REPO, executionHostId: 'local' as const }
      const hostBRepo = { ...TEST_REPO, executionHostId: 'runtime:env-b' as const }
      seedStore(store, {
        repos: [hostARepo, hostBRepo],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })

      const approvalPromise = reviewOrcaYamlApproval(
        store.getState,
        TEST_REPO.id,
        'archive',
        'local',
        'deleted-archive'
      )
      await checkStarted
      // Remove host A after its hook read has started so only host B remains when it resolves.
      seedStore(store, { repos: [hostBRepo] })
      resolveCheck({
        status: 'ok',
        hasHooks: true,
        hooks: { scripts: { archive: 'sh a.sh' } },
        mayNeedUpdate: false
      })

      expect(await approvalPromise).toEqual({ decision: 'skip', skipReason: 'inspection-failed' })
      expect(checkHooks).toHaveBeenCalledTimes(1)
      expect(openModal).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aborts a stalled pre-modal settings review and unblocks queued successors', async () => {
    const { promise: firstStarted, resolve: markFirstStarted } = Promise.withResolvers<void>()
    let callCount = 0
    const checkHooks = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        markFirstStarted()
        return new Promise(() => {})
      }
      return Promise.resolve({
        status: 'ok',
        hasHooks: true,
        hooks: { scripts: { setup: 'pnpm install' } },
        mayNeedUpdate: false
      })
    })
    vi.stubGlobal('window', {
      api: {
        hooks: { check: checkHooks },
        ui: { set: vi.fn().mockResolvedValue(undefined) }
      }
    })
    try {
      const store = createTestStore()
      const openModal = vi.fn((_kind: string, data?: Record<string, unknown>) => {
        if (typeof data?.onResolve === 'function') {
          data.onResolve('skip')
        }
      })
      seedStore(store, {
        repos: [TEST_REPO],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })
      const ac = new AbortController()
      const stalled = reviewOrcaYamlApproval(
        store.getState,
        TEST_REPO.id,
        'setup',
        'local',
        'settings',
        undefined,
        ac.signal
      )
      const successor = reviewOrcaYamlApproval(
        store.getState,
        TEST_REPO.id,
        'setup',
        'local',
        'settings'
      )
      await firstStarted
      ac.abort()
      expect(await stalled).toEqual({ decision: 'skip', skipReason: 'cancelled' })
      expect(await successor).toEqual({
        decision: 'skip',
        skipReason: 'declined',
        hasSharedScript: true
      })
      expect(openModal).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows an error toast when review inspection fails from the toast or settings, but stays silent on cancel', async () => {
    let failCheck = false
    const checkHooks = vi.fn(async () =>
      failCheck
        ? { status: 'error', hasHooks: false, hooks: null, mayNeedUpdate: false }
        : {
            status: 'ok',
            hasHooks: true,
            hooks: { scripts: { setup: 'pnpm install', archive: 'sh a.sh' } },
            mayNeedUpdate: false
          }
    )
    vi.stubGlobal('window', {
      api: {
        hooks: { check: checkHooks },
        ui: { set: vi.fn().mockResolvedValue(undefined) }
      }
    })
    try {
      const store = createTestStore()
      const openModal = vi.fn((_kind: string, data?: Record<string, unknown>) => {
        if (typeof data?.onResolve === 'function') {
          data.onResolve('skip')
        }
      })
      seedStore(store, {
        repos: [TEST_REPO],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })

      const removal = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(removal.warn({ archiveHookSkipped: { reason: 'skipped' } })).toBe(true)
      const reviewAction = toastWarningSpy.mock.calls.at(-1)?.[1]?.action

      failCheck = true
      reviewAction?.onClick()
      await vi.waitFor(() => expect(toastErrorSpy).toHaveBeenCalledTimes(1))
      expect(toastErrorSpy).toHaveBeenLastCalledWith("Couldn't load orca.yaml for approval.", {
        description:
          'Check that the repository host is reachable and orca.yaml is valid, then try again.'
      })

      toastErrorSpy.mockClear()
      const activeAc = new AbortController()
      const onSettled = vi.fn()
      await requestSettingsOrcaYamlApproval(
        TEST_REPO.id,
        'setup',
        'local',
        activeAc.signal,
        onSettled,
        store.getState
      )
      expect(toastErrorSpy).toHaveBeenCalledTimes(1)
      expect(onSettled).toHaveBeenCalledTimes(1)

      toastErrorSpy.mockClear()
      const cancelledAc = new AbortController()
      cancelledAc.abort()
      await requestSettingsOrcaYamlApproval(
        TEST_REPO.id,
        'setup',
        'local',
        cancelledAc.signal,
        onSettled,
        store.getState
      )
      expect(toastErrorSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows an error toast on Approve when orca.yaml is malformed or empty (hasHooks true, hooks null)', async () => {
    let unreadable = false
    vi.stubGlobal('window', {
      api: {
        hooks: {
          check: vi.fn(async () =>
            unreadable
              ? { status: 'ok', hasHooks: true, hooks: null, mayNeedUpdate: false }
              : {
                  status: 'ok',
                  hasHooks: true,
                  hooks: { scripts: { archive: 'rm -rf tmp' } },
                  mayNeedUpdate: false
                }
          )
        },
        ui: { set: vi.fn().mockResolvedValue(undefined) }
      }
    })
    try {
      const store = createTestStore()
      const openModal = vi.fn((_kind: string, data?: Record<string, unknown>) => {
        if (typeof data?.onResolve === 'function') {
          data.onResolve('skip')
        }
      })
      seedStore(store, {
        repos: [TEST_REPO],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })

      const removal = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        TEST_REPO.id,
        'local',
        false
      )
      expect(removal.warn({ archiveHookSkipped: { reason: 'skipped' } })).toBe(true)
      const reviewAction = toastWarningSpy.mock.calls.at(-1)?.[1]?.action

      unreadable = true
      openModal.mockClear()
      reviewAction?.onClick()
      await vi.waitFor(() => expect(toastErrorSpy).toHaveBeenCalledTimes(1))
      expect(openModal).not.toHaveBeenCalled()

      const direct = await reviewOrcaYamlApproval(
        store.getState,
        TEST_REPO.id,
        'archive',
        'local',
        'deleted-archive'
      )
      expect(direct).toEqual({ decision: 'skip', skipReason: 'inspection-failed' })
      expect(openModal).not.toHaveBeenCalled()

      toastErrorSpy.mockClear()
      await requestSettingsOrcaYamlApproval(
        TEST_REPO.id,
        'setup',
        'local',
        new AbortController().signal,
        vi.fn(),
        store.getState
      )
      expect(toastErrorSpy).toHaveBeenCalledTimes(1)
      expect(openModal).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps running local archive scripts under run-both when orca.yaml is valid empty (hasHooks true, hooks null)', async () => {
    vi.stubGlobal('window', {
      api: {
        hooks: {
          check: vi.fn().mockResolvedValue({
            status: 'ok',
            hasHooks: true,
            hooks: null,
            mayNeedUpdate: false
          })
        },
        ui: { set: vi.fn().mockResolvedValue(undefined) }
      }
    })
    try {
      const store = createTestStore()
      const openModal = vi.fn()
      const repoWithLocalArchive = {
        ...TEST_REPO,
        hookSettings: {
          mode: 'auto' as const,
          commandSourcePolicy: 'run-both' as const,
          scripts: { setup: '', archive: 'rm -rf local-tmp' }
        }
      }
      seedStore(store, {
        repos: [repoWithLocalArchive],
        trustedOrcaHooks: {},
        openModal,
        closeModal: vi.fn()
      })

      const removal = await prepareWorktreeArchiveHookRemoval(
        store.getState,
        repoWithLocalArchive.id,
        'local',
        false
      )
      expect(removal.skipArchive).toBe(false)
      expect(openModal).not.toHaveBeenCalled()
      expect(removal.warn({ archiveHookRan: true })).toBe(false)
      expect(toastWarningSpy).not.toHaveBeenCalled()
      expect(toastErrorSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
