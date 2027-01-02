import { afterEach, describe, expect, it, vi } from 'vitest'
import { StorageAdmissionError, createDeniedDecision } from './index'
import { DeferredProviderOwner } from '../provider-process/deferred-provider-owner'
import type { ProviderSpawnSpec } from '../provider-process/provider-process-supervisor'

const DENIED_DECISION = createDeniedDecision(
  { launchClass: 'managed-workspace', route: 'provider-hosted', agent: 'claude' },
  'refused',
  'headroom gate refused'
)

vi.mock('../daemon/executable-host/macos/daemon-mac-code-identity', () => ({
  inspectMacProcessCodeIdentity: () => ({
    identity: 'resolved',
    executablePath: '/app/Orca Agents'
  })
}))

vi.mock('../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnWorkerReadyNow: () => true,
  whenSpawnWorkerReady: async () => true,
  spawnProviderOwnerOnWorkerThread: async () => {
    throw new StorageAdmissionError(DENIED_DECISION)
  }
}))

function makeProviderSpec(): ProviderSpawnSpec {
  return {
    program: '/app/orca-provider-exec',
    args: ['--cli-input-fd7', '1000', '3000', 'session', 'stdin-end-and-sigterm', '--', 'claude'],
    command: 'claude',
    env: {},
    cwd: '/tmp/work',
    detached: true,
    supervised: true,
    scriptOwner: false,
    lifetime: 'session',
    closeRequest: 'stdin-end-and-sigterm',
    stdinEndGraceMs: 1_000,
    sigtermGraceMs: 3_000
  }
}

describe('storage admission denial suppresses every fallback branch', () => {
  const originalPlatform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.restoreAllMocks()
  })

  it('stops hosted launch without calling direct/worker fallback when RPC reports terminal denial', async () => {
    const { launchProviderOwner } = await import('../provider-process/hosted-provider-launch')
    const owner = new DeferredProviderOwner()
    for (const stream of owner.stdio) {
      stream?.on('error', () => {})
    }
    const spawnHere = vi.fn()
    const errorPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    const identity = {
      launchNonce: 'nonce-1',
      pid: process.pid,
      providerSpawn: true,
      protocolVersion: 75,
      socketPath: '/tmp/x.sock'
    }
    let spawnProviderCalls = 0
    await launchProviderOwner(
      owner,
      makeProviderSpec(),
      {
        getClient: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DaemonClient stub covering methods invoked by launchProviderOwner.
          ({
            ensureConnectedWithin: async () => {},
            getDaemonIdentity: () => identity,
            request: async (type: string) => {
              if (type === 'ping') {
                return {}
              }
              if (type === 'probeProviderCwd') {
                return { outcome: 'ok' }
              }
              if (type === 'spawnProvider') {
                spawnProviderCalls += 1
                throw new Error('storage_admission_denied:refused:headroom gate refused')
              }
              return null
            }
          }) as never,
        reportCwd: () => {}
      },
      spawnHere,
      false
    )
    const err = await errorPromise
    expect(spawnProviderCalls).toBe(1)
    expect(err.message).toContain('storage_admission_denied:refused:')
    expect(spawnHere).not.toHaveBeenCalled()
  })

  it('stops hosted launch without fallback when RPC returns spawnError STORAGE_ADMISSION_DENIED', async () => {
    const { launchProviderOwner } = await import('../provider-process/hosted-provider-launch')
    const owner = new DeferredProviderOwner()
    for (const stream of owner.stdio) {
      stream?.on('error', () => {})
    }
    const spawnHere = vi.fn()
    const errorPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    const identity = {
      launchNonce: 'nonce-2',
      pid: process.pid,
      providerSpawn: true,
      protocolVersion: 75,
      socketPath: '/tmp/x.sock'
    }
    await launchProviderOwner(
      owner,
      makeProviderSpec(),
      {
        getClient: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DaemonClient stub covering methods invoked by launchProviderOwner.
          ({
            ensureConnectedWithin: async () => {},
            getDaemonIdentity: () => identity,
            request: async (type: string) => {
              if (type === 'ping') {
                return {}
              }
              if (type === 'probeProviderCwd') {
                return { outcome: 'ok' }
              }
              if (type === 'spawnProvider') {
                return {
                  spawnError: { code: 'STORAGE_ADMISSION_DENIED', path: '/app/orca-provider-exec' }
                }
              }
              return null
            }
          }) as never,
        reportCwd: () => {}
      },
      spawnHere,
      false
    )
    const err = await errorPromise
    expect(err.message).toContain('storage_admission_denied:refused:')
    expect(spawnHere).not.toHaveBeenCalled()
  })

  it('stops worker launch without calling spawnHere when worker rejects with terminal denial', async () => {
    const { launchProviderOwnerOnWorker } =
      await import('../provider-process/worker-provider-owner-launch')
    const owner = new DeferredProviderOwner()
    for (const stream of owner.stdio) {
      stream?.on('error', () => {})
    }
    const spawnHere = vi.fn()
    const errorPromise = new Promise<Error>((resolve) => owner.once('error', resolve))
    await launchProviderOwnerOnWorker(owner, makeProviderSpec(), spawnHere, 2_000)
    expect(await errorPromise).toBeInstanceOf(StorageAdmissionError)
    expect(spawnHere).not.toHaveBeenCalled()
  })

  it('stops spawnNativeDaemonPty without trying Windows fallback shells on terminal denial or fallback mismatch', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const { spawnNativeDaemonPty } = await import('../daemon/pty-subprocess/native-pty-spawn')
    const ptyDenied = createDeniedDecision(
      { launchClass: 'managed-workspace', route: 'pty-native', agent: 'claude' },
      'refused',
      'volume unavailable'
    )
    let assertionCalls = 0
    await expect(
      spawnNativeDaemonPty({
        shellPath: 'C:\\Windows\\System32\\cmd.exe',
        shellArgs: [],
        spawnCwd: 'C:\\work',
        env: {},
        cols: 80,
        rows: 24,
        storageAdmissionDecision: ptyDenied,
        assertCreateAllowed: () => {
          assertionCalls += 1
        },
        windowsFallbackAttempts: [
          {
            shellPath: 'C:\\Windows\\System32\\cmd.exe',
            shellArgs: [],
            effectiveCwd: 'C:\\work',
            validationCwd: 'C:\\work',
            startupCommandDeliveredInShellArgs: false
          },
          {
            shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
            shellArgs: [],
            effectiveCwd: 'C:\\internal\\fallback',
            validationCwd: 'C:\\internal\\fallback',
            startupCommandDeliveredInShellArgs: false
          }
        ]
      })
    ).rejects.toBeInstanceOf(StorageAdmissionError)
    expect(assertionCalls).toBe(1)

    const { buildProviderStorageAdmissionPlan, computeOutputPlanDigest, currentExecutionIdentity } =
      await import('./index')
    const plan = {
      ...buildProviderStorageAdmissionPlan({ command: 'cmd.exe', cwd: 'C:\\work' }, 'pty-native'),
      attemptId: 'pty-win-1',
      agent: 'shell'
    }
    const admittedDecision = {
      status: 'admitted' as const,
      attemptId: plan.attemptId,
      executionIdentity: currentExecutionIdentity('local'),
      launchClass: plan.launchClass,
      route: plan.route,
      agent: plan.agent,
      outputPlanDigest: computeOutputPlanDigest(plan),
      canonicalCwd: 'D:\\ext\\workspace',
      canonicalRoots: {
        workspace: 'D:\\ext\\workspace',
        build: 'D:\\ext\\build',
        cache: 'D:\\ext\\cache',
        scratch: 'D:\\ext\\scratch',
        render: 'D:\\ext\\render',
        vm: 'D:\\ext\\vm'
      },
      envPatch: {},
      decidedAtMs: 0,
      monotonicExpiresAtMs: performance.now() + 5_000
    }
    // Attempting primary with non-canonical cwd must fail terminally without trying fallback.
    await expect(
      spawnNativeDaemonPty({
        shellPath: 'C:\\Windows\\System32\\cmd.exe',
        shellArgs: [],
        spawnCwd: 'C:\\internal\\unadmitted',
        env: {},
        cols: 80,
        rows: 24,
        storageAdmissionDecision: admittedDecision,
        storageAdmissionPlan: plan,
        windowsFallbackAttempts: [
          {
            shellPath: 'C:\\Windows\\System32\\cmd.exe',
            shellArgs: [],
            effectiveCwd: 'C:\\internal\\unadmitted',
            validationCwd: 'C:\\internal\\unadmitted',
            startupCommandDeliveredInShellArgs: false
          },
          {
            shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
            shellArgs: [],
            effectiveCwd: 'C:\\internal\\fallback',
            validationCwd: 'C:\\internal\\fallback',
            startupCommandDeliveredInShellArgs: false
          }
        ]
      })
    ).rejects.toMatchObject({ code: 'invalid_root_path' })
  })

  it.skipIf(process.platform === 'win32')(
    'signals POSIX -pgid at most once, treats EPERM as alive, and fails verification at wait bound',
    async () => {
      const { terminateStorageAdmissionHelperGroup } =
        await import('./helper-storage-admission-process')
      vi.useFakeTimers()
      const sigkillTargets: number[] = []
      const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (signal === 'SIGKILL') {
          sigkillTargets.push(pid)
          return true
        }
        if (signal === 0) {
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        }
        return true
      })
      try {
        const pending = terminateStorageAdmissionHelperGroup(999_999)
        await vi.advanceTimersByTimeAsync(600)
        expect(await pending).toBe(false)
        expect(sigkillTargets).toEqual([-999_999])

        // Control: ESRCH establishes absence cleanly with one SIGKILL.
        sigkillTargets.length = 0
        killSpy.mockImplementation((pid, signal) => {
          if (signal === 'SIGKILL') {
            sigkillTargets.push(pid)
            return true
          }
          throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
        })
        expect(await terminateStorageAdmissionHelperGroup(999_998)).toBe(true)
        expect(sigkillTargets).toEqual([-999_998])
      } finally {
        killSpy.mockRestore()
        vi.useRealTimers()
      }
    }
  )

  it('consumes rejected prepareOwnerScope promise when admission is already expired (zero unhandledRejection)', async () => {
    const { StorageAdmissionAttemptCache, currentExecutionIdentity: _unused } =
      await import('./index')
    void _unused
    const { installProviderOwnerScope, spawnProviderProcess } =
      await import('../provider-process/provider-process-spawn')
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const basePerfNow = performance.now()
    let expireNow = false
    const perfSpy = vi
      .spyOn(performance, 'now')
      .mockImplementation(() => (expireNow ? basePerfNow + 60_000 : basePerfNow))
    const spawnImpl = vi.fn()
    try {
      installProviderOwnerScope(null, () => {
        expireNow = true
        return Promise.reject(new Error('expired-prep-rejection'))
      })
      const child = spawnProviderProcess(makeProviderSpec(), spawnImpl, false, undefined, {
        attemptId: 'scope-already-expired-1',
        deadlineMs: 5_000,
        evaluateOptions: {
          policy: {
            schemaVersion: 1,
            enabled: true,
            deadlineMs: 5_000,
            allowControlRecoveryBypass: true,
            adapter: {
              kind: 'native',
              roots: {
                workspace: '/mnt/ext/workspace',
                build: '/mnt/ext/build',
                cache: '/mnt/ext/cache',
                scratch: '/mnt/ext/scratch',
                render: '/mnt/ext/render',
                vm: '/mnt/ext/vm'
              }
            }
          },
          cache: new StorageAdmissionAttemptCache(),
          logger: () => {},
          adapter: {
            async evaluate() {
              return {
                status: 'admitted',
                canonicalRoots: {
                  workspace: '/mnt/ext/workspace',
                  build: '/mnt/ext/build',
                  cache: '/mnt/ext/cache',
                  scratch: '/mnt/ext/scratch',
                  render: '/mnt/ext/render',
                  vm: '/mnt/ext/vm'
                }
              }
            }
          }
        }
      })
      const err = await new Promise<Error>((resolve) => child.once('error', resolve))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(err).toBeInstanceOf(StorageAdmissionError)
      expect(err.message).toContain('deadline_exceeded')
      expect(spawnImpl).not.toHaveBeenCalled()
      expect(unhandled).toEqual([])
    } finally {
      installProviderOwnerScope(null)
      perfSpy.mockRestore()
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
