import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalLifecycleProvider } from '../../../ipc/pty/provider/local-lifecycle-routing'
import { stopMissingWorktreeTerminals } from './missing-worktree-terminal-reconciliation'
import { OrcaRuntimeService } from '../../orca-runtime'
import { sweepProviderByPrefix } from './worktree-pty-surface-sweeps'
import type { LocalPtyLifecycleProvider } from '../../../providers/pty/local-lifecycle-provider'

const worktreeId = 'repo::/fixture'
const standardId = worktreeId.concat('@@standard')
const rexId = worktreeId.concat('@@rex-fixture')
function owner(id: string): LocalPtyLifecycleProvider {
  return {
    listProcesses: vi.fn(async () => [{ id, cwd: '/fixture', title: '', worktreeId }]),
    shutdown: vi.fn(async () => {}),
    getForegroundProcess: async () => null,
    hasChildProcesses: async () => false
  }
}

describe('independent local backend teardown', () => {
  const now = 1_800_000_000_000
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now }))
  afterEach(() => vi.useRealTimers())

  it('stops the standard owner without waiting for a stalled Rex inventory', async () => {
    const standard = owner(standardId)
    const rex = owner(rexId)
    const pending = Promise.withResolvers<never>()
    vi.mocked(rex.listProcesses).mockReturnValue(pending.promise)
    const routed = createLocalLifecycleProvider(standard, rex)
    const stopped = vi.fn()
    const sweep = sweepProviderByPrefix(
      worktreeId,
      routed,
      now + 10000,
      async (_id, stop) => {
        const success = await stop()
        return { stopped: success, owner: success }
      },
      stopped
    )
    try {
      await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith(standardId))
      expect(standard.shutdown).toHaveBeenCalledOnce()
      expect(rex.shutdown).not.toHaveBeenCalled()
    } finally {
      pending.reject(new Error('Rex unavailable'))
      await expect(sweep).resolves.toBe(1)
    }
  })

  it('shares a single full snapshot per owner across missing worktrees', async () => {
    const standard = owner(standardId)
    const rex = owner(rexId)
    const missing = [worktreeId, 'repo::/other']
    const census = (suffix: string) => async (opts?: { worktreeId?: string }) =>
      missing
        .filter((id) => !opts?.worktreeId || id === opts.worktreeId)
        .map((id) => ({ id: id.concat(suffix), cwd: '', title: '', worktreeId: id }))
    vi.mocked(standard.listProcesses).mockImplementation(census('@@standard'))
    vi.mocked(rex.listProcesses).mockImplementation(census('@@rex-fixture'))
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'stopTerminalsForWorktree').mockResolvedValue({ stopped: 0 })
    const result = await stopMissingWorktreeTerminals(
      { id: 'repo', path: '/fixture', displayName: 'Fixture', badgeColor: '', addedAt: 1 },
      missing,
      [],
      { runtime, getLocalProvider: () => createLocalLifecycleProvider(standard, rex) }
    )
    expect(result.stoppedWorktreeIds).toEqual(missing)
    expect(standard.listProcesses).toHaveBeenCalledOnce()
    expect(rex.listProcesses).toHaveBeenCalledOnce()
    expect(standard.shutdown).toHaveBeenCalledTimes(2)
    expect(rex.shutdown).toHaveBeenCalledTimes(2)
  })

  it('still refuses proof-requiring removal after stopping the responding owner', async () => {
    const standard = owner(standardId)
    const rex = owner(rexId)
    vi.mocked(rex.listProcesses).mockRejectedValue(new Error('Rex unavailable'))
    const routed = createLocalLifecycleProvider(standard, rex)
    await expect(routed.listProcesses()).rejects.toThrow('Rex unavailable')
    await expect(
      sweepProviderByPrefix(
        worktreeId,
        routed,
        now + 10000,
        async (_id, stop) => {
          const success = await stop()
          return { stopped: success, owner: success }
        },
        undefined,
        true
      )
    ).rejects.toThrow('Rex unavailable')
    expect(standard.shutdown).toHaveBeenCalledOnce()
    expect(rex.shutdown).not.toHaveBeenCalled()
  })
})
