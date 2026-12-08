import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getSetupScriptProbeSignature } from './setup-guide-progress-readiness'
import {
  ensureSetupScriptProbe,
  readSetupScriptProbeCache,
  resetSetupScriptProbeCacheForTests
} from './setup-script-probe-cache'

const checkRuntimeHooksMock = vi.fn()

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', () => ({
  checkRuntimeHooks: (...args: unknown[]) => checkRuntimeHooksMock(...args)
}))

function makeRepo(id: string, overrides: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/tmp/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git',
    ...overrides
  }
}

describe('setup-script-probe-cache invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    checkRuntimeHooksMock.mockReset()
    resetSetupScriptProbeCacheForTests()
  })

  afterEach(() => {
    resetSetupScriptProbeCacheForTests()
    vi.useRealTimers()
  })

  it('keeps probe signature canonical regardless of activeRepoId reordering', () => {
    const repoA = makeRepo('repo-a')
    const repoB = makeRepo('repo-b', { connectionId: 'ssh-1' })
    const settings = { activeRuntimeEnvironmentId: null }

    expect(getSetupScriptProbeSignature(settings, [repoA, repoB])).toBe(
      getSetupScriptProbeSignature(settings, [repoB, repoA])
    )
  })

  it('deduplicates concurrent consumers into one hooks:check pass and skips dialable SSH repos', async () => {
    const local1 = makeRepo('local-1')
    const local2 = makeRepo('local-2')
    const sshRepo = makeRepo('ssh-repo', { connectionId: 'ssh-box' })
    const repos = [local1, sshRepo, local2]
    const signature = getSetupScriptProbeSignature({ activeRuntimeEnvironmentId: null }, repos)!

    let resolveFirst!: (val: unknown) => void
    checkRuntimeHooksMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({
        status: 'ok',
        hasHooks: true,
        hooks: { scripts: { setup: 'pnpm install' } },
        mayNeedUpdate: false
      })

    // Three concurrent mounted consumers (observer, sidebar entry, help menu) share one pass.
    ensureSetupScriptProbe(signature, repos, 15_000, { refresh: true })
    ensureSetupScriptProbe(signature, repos, 15_000, { refresh: true })
    ensureSetupScriptProbe(signature, repos, 15_000, { refresh: true })

    expect(checkRuntimeHooksMock).toHaveBeenCalledTimes(1)
    expect(checkRuntimeHooksMock).toHaveBeenCalledWith('local', 'local-1', { background: true })

    resolveFirst({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
    await vi.advanceTimersByTimeAsync(0)

    // Only local-1 and local-2 were probed; ssh-repo was skipped.
    expect(checkRuntimeHooksMock).toHaveBeenCalledTimes(2)
    expect(checkRuntimeHooksMock).toHaveBeenNthCalledWith(2, 'local', 'local-2', {
      background: true
    })
    expect(readSetupScriptProbeCache()).toEqual({
      signature,
      ready: true,
      hasSetupScript: true
    })
  })

  it('discards stale probe results when the signature changes mid-run', async () => {
    const repoOld = makeRepo('repo-old')
    const repoNew = makeRepo('repo-new')
    const sigOld = getSetupScriptProbeSignature({ activeRuntimeEnvironmentId: null }, [repoOld])!
    const sigNew = getSetupScriptProbeSignature({ activeRuntimeEnvironmentId: null }, [repoNew])!

    let resolveOld!: (val: unknown) => void
    checkRuntimeHooksMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve
          })
      )
      .mockResolvedValueOnce({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })

    ensureSetupScriptProbe(sigOld, [repoOld], 15_000)
    ensureSetupScriptProbe(sigNew, [repoNew], 15_000)

    await Promise.resolve()
    await Promise.resolve()
    expect(readSetupScriptProbeCache()).toEqual({
      signature: sigNew,
      ready: true,
      hasSetupScript: false
    })

    // Stale old run resolving with true must not overwrite the newer signature.
    resolveOld({
      status: 'ok',
      hasHooks: true,
      hooks: { scripts: { setup: 'echo old' } },
      mayNeedUpdate: false
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(readSetupScriptProbeCache()).toEqual({
      signature: sigNew,
      ready: true,
      hasSetupScript: false
    })
  })

  it('refreshes the same signature when underlying orca.yaml appears or after a timeout', async () => {
    const repo = makeRepo('repo-1')
    const signature = getSetupScriptProbeSignature({ activeRuntimeEnvironmentId: null }, [repo])!

    // First run wedges past timeout -> settles false.
    let resolveWedged!: (val: unknown) => void
    checkRuntimeHooksMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWedged = resolve
        })
    )

    ensureSetupScriptProbe(signature, [repo], 5_000, { refresh: true })
    vi.advanceTimersByTime(5_000)
    expect(readSetupScriptProbeCache()).toEqual({
      signature,
      ready: true,
      hasSetupScript: false
    })

    // A newly mounted consumer (e.g. opening the Setup Guide modal) retries and picks up the new orca.yaml.
    checkRuntimeHooksMock.mockResolvedValueOnce({
      status: 'ok',
      hasHooks: true,
      hooks: { scripts: { setup: 'pnpm setup' } },
      mayNeedUpdate: false
    })
    ensureSetupScriptProbe(signature, [repo], 5_000, { refresh: true })
    await Promise.resolve()
    await Promise.resolve()

    expect(readSetupScriptProbeCache()).toEqual({
      signature,
      ready: true,
      hasSetupScript: true
    })

    // The earlier timed-out promise finally resolving false must not clobber the newer true result.
    resolveWedged({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
    await Promise.resolve()
    expect(readSetupScriptProbeCache()).toEqual({
      signature,
      ready: true,
      hasSetupScript: true
    })
  })
})
