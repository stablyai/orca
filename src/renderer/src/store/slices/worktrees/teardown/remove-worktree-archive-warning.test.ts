import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { TEST_REPO } from '../../../repos/repo.test-fixture'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { confirmScriptContent } from '@/runtime/repo-hooks/hook-script-confirmation'
import {
  hasEffectiveLocalArchiveScript,
  resolveArchiveHookWarningCopy,
  type ArchiveHookWarningInput
} from './archive-hook-warning-toast'

const { toastWarningSpy, callRuntimeRpcMock, supportsCapabilityMock } = vi.hoisted(() => ({
  toastWarningSpy: vi.fn(),
  callRuntimeRpcMock: vi.fn(),
  supportsCapabilityMock: vi.fn(async () => true)
}))

vi.mock('sonner', () => ({ toast: { warning: toastWarningSpy, error: vi.fn() } }))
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
      "Archive script didn't run: Orca couldn't verify orca.yaml trust before deletion.",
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
})
