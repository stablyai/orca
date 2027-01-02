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
})
