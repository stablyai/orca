import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  STORAGE_ADMISSION_POLICY_PATH_ENV,
  StorageAdmissionAttemptCache,
  StorageAdmissionError,
  admitProviderRelaySpec,
  admitPtyLaunchOptions,
  applyStorageAdmissionToSpec,
  buildProviderStorageAdmissionPlan,
  collectExplicitEnvKeys,
  collectKnownOutputDestinations,
  computeOutputPlanDigest,
  createDeniedDecision,
  currentExecutionIdentity,
  mergeCanonicalEnvPatch,
  resetStorageAdmissionPolicyCacheForTests,
  resolvePreAdmittedProviderSpec,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionHostPolicy,
  type StorageAdmissionPlan
} from './index'
import {
  installProviderOwnerScope,
  spawnProviderProcess
} from '../provider-process/provider-process-spawn'
import {
  createProviderSpawnSpec,
  type ProviderSpawnSpec
} from '../provider-process/provider-process-supervisor'
import { buildProviderRelaySpawnArgs } from '../daemon/provider-relay/provider-relay-process-options'
import { providerRelaySpawnSpec } from '../provider-relay/provider-relay-spawn-request'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { spawnSettlingUnanswered } from '../provider-relay/provider-relay-unanswered-spawn'
import { spawnHostedProvider } from '../daemon/server/daemon-provider-spawn'

const VALID_ROOTS: StorageAdmissionCanonicalRoots = {
  workspace: '/mnt/ext/workspace',
  build: '/mnt/ext/build',
  cache: '/mnt/ext/cache',
  scratch: '/mnt/ext/scratch',
  render: '/mnt/ext/render',
  vm: '/mnt/ext/vm'
}

const VALID_POLICY: StorageAdmissionHostPolicy = {
  schemaVersion: 1,
  enabled: true,
  deadlineMs: 1_000,
  allowControlRecoveryBypass: true,
  adapter: { kind: 'native', roots: VALID_ROOTS }
}

const DENIED_DECISION = createDeniedDecision(
  { launchClass: 'managed-workspace', route: 'provider-hosted', agent: 'claude' },
  'refused',
  'headroom gate refused'
)

function makeProviderSpec(overrides: Partial<ProviderSpawnSpec> = {}): ProviderSpawnSpec {
  return {
    program: '/app/orca-provider-exec',
    args: ['--cli-input-fd7', '1000', '3000', 'session', 'stdin-end-and-sigterm', '--', 'claude'],
    command: 'claude',
    env: { TMPDIR: '/internal/tmp' },
    cwd: '/tmp/work',
    detached: true,
    supervised: true,
    scriptOwner: false,
    lifetime: 'session',
    closeRequest: 'stdin-end-and-sigterm',
    stdinEndGraceMs: 1_000,
    sigtermGraceMs: 3_000,
    ...overrides
  }
}

describe('storage admission choke points preserve terminal denial and orca-provider-exec', () => {
  const tempDirs: string[] = []
  const savedPolicyEnv = process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]

  afterEach(() => {
    if (savedPolicyEnv === undefined) {
      delete process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
    } else {
      process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = savedPolicyEnv
    }
    resetStorageAdmissionPolicyCacheForTests()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('throws terminally in spawnProviderProcess when decision is denied without invoking spawnImpl', () => {
    const spawnImpl = vi.fn()
    expect(() =>
      spawnProviderProcess(makeProviderSpec(), spawnImpl, true, undefined, {
        decision: DENIED_DECISION
      })
    ).toThrow(StorageAdmissionError)
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it('enforces mandatory binding checks on every reused decision and never lets disabled suppress host policy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-admission-hook-'))
    tempDirs.push(dir)
    const policyPath = join(dir, 'storage-admission.json')
    writeFileSync(policyPath, JSON.stringify(VALID_POLICY), 'utf8')
    chmodSync(policyPath, 0o600)
    process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = policyPath
    resetStorageAdmissionPolicyCacheForTests()

    const spec = makeProviderSpec()
    const disabledBypass = resolvePreAdmittedProviderSpec(spec, 'provider-direct', {
      decision: { status: 'disabled' }
    })
    expect(disabledBypass.policyActive).toBe(true)

    const plan = buildProviderStorageAdmissionPlan(spec, 'provider-direct', {
      attemptId: 'bind-1'
    })
    const validDecision: StorageAdmissionAdmittedDecision = {
      status: 'admitted',
      attemptId: 'bind-1',
      executionIdentity: currentExecutionIdentity('local'),
      launchClass: plan.launchClass,
      route: plan.route,
      agent: plan.agent,
      outputPlanDigest: computeOutputPlanDigest(plan),
      canonicalCwd: '/mnt/ext/workspace',
      canonicalRoots: VALID_ROOTS,
      envPatch: { TMPDIR: '/mnt/ext/scratch' },
      decidedAtMs: 0,
      monotonicExpiresAtMs: performance.now() + 5_000
    }

    // Missing attemptId must fail closed (never bypass binding).
    expect(() =>
      resolvePreAdmittedProviderSpec(spec, 'provider-direct', { decision: validDecision })
    ).toThrow(StorageAdmissionError)

    // Mismatched route must fail closed.
    expect(() =>
      resolvePreAdmittedProviderSpec(spec, 'provider-hosted', {
        attemptId: 'bind-1',
        decision: validDecision
      })
    ).toThrow(StorageAdmissionError)

    // Expired decision must fail closed.
    expect(() =>
      resolvePreAdmittedProviderSpec(spec, 'provider-direct', {
        attemptId: 'bind-1',
        decision: { ...validDecision, monotonicExpiresAtMs: performance.now() - 1 }
      })
    ).toThrow(StorageAdmissionError)

    // Valid matching decision reuses without re-evaluating and applies canonical cwd/env.
    const ok = resolvePreAdmittedProviderSpec(spec, 'provider-direct', {
      attemptId: 'bind-1',
      decision: validDecision
    })
    expect(ok.policyActive).toBe(false)
    expect(ok.spec.cwd).toBe('/mnt/ext/workspace')
    expect(ok.spec.env.TMPDIR).toBe('/mnt/ext/scratch')
  })

  it('gates spawnProviderProcess asynchronously before spawnImpl and preserves orca-provider-exec on admit', async () => {
    const capturedSpecs: ProcessSpec[] = []
    const spawnImpl = vi.fn((spec: ProcessSpec) => {
      capturedSpecs.push(spec)
      throw new Error('stop-after-capture')
    })
    const deniedChild = spawnProviderProcess(makeProviderSpec(), spawnImpl, false, undefined, {
      attemptId: 'p-deny',
      evaluateOptions: {
        policy: VALID_POLICY,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate() {
            return { status: 'denied', code: 'refused', safeReason: 'full', terminal: true }
          }
        }
      }
    })
    const deniedErr = await new Promise<Error>((resolve) => deniedChild.once('error', resolve))
    expect(deniedErr).toBeInstanceOf(StorageAdmissionError)
    expect(spawnImpl).not.toHaveBeenCalled()

    const admittedChild = spawnProviderProcess(makeProviderSpec(), spawnImpl, false, undefined, {
      attemptId: 'p-admit',
      evaluateOptions: {
        policy: VALID_POLICY,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate() {
            return { status: 'admitted', canonicalRoots: VALID_ROOTS }
          }
        }
      }
    })
    const capturedErr = await new Promise<Error>((resolve) => admittedChild.once('error', resolve))
    expect(capturedErr.message).toBe('stop-after-capture')
    expect(spawnImpl).toHaveBeenCalledTimes(1)
    const calledSpec = capturedSpecs[0]!
    expect(calledSpec.program).toBe('/app/orca-provider-exec')
    expect(calledSpec.cwd).toBe('/mnt/ext/workspace')
    expect(calledSpec.env?.TMPDIR).toBe('/mnt/ext/scratch')
  })

  it('reuses a single relay admission decision in spawnProviderProcess without re-evaluating', async () => {
    const spec = makeProviderSpec()
    let evalCalls = 0
    const relayAdmission = await admitProviderRelaySpec(spec, 'chat-1', 'claude', {
      evaluateOptions: {
        policy: VALID_POLICY,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate() {
            evalCalls += 1
            return { status: 'admitted', canonicalRoots: VALID_ROOTS }
          }
        }
      }
    })
    expect(evalCalls).toBe(1)
    expect(relayAdmission?.decision?.status).toBe('admitted')
    const reused = resolvePreAdmittedProviderSpec(spec, 'provider-relay', relayAdmission)
    expect(reused.policyActive).toBe(false)
    expect(reused.spec.cwd).toBe('/mnt/ext/workspace')
    expect(reused.spec.env.TMPDIR).toBe('/mnt/ext/scratch')
  })

  it('does not spawn in spawnHostedProvider when admission is denied or expires during connectPipe', async () => {
    await expect(
      spawnHostedProvider(
        {
          nonce: 'a'.repeat(64),
          path: '/tmp/provider-owner.sock',
          program: '/app/orca-provider-exec',
          args: [],
          cwd: '/tmp/work',
          env: {}
        },
        true,
        {
          policy: VALID_POLICY,
          cache: new StorageAdmissionAttemptCache(),
          logger: () => {},
          adapter: {
            async evaluate() {
              return { status: 'denied', code: 'refused', safeReason: 'denied', terminal: true }
            }
          }
        }
      )
    ).rejects.toBeInstanceOf(StorageAdmissionError)

    const sockDir = mkdtempSync(join(tmpdir(), 'orca-hosted-sock-'))
    tempDirs.push(sockDir)
    const sockPath = join(sockDir, 'owner.sock')
    const abortDuringConnect = new AbortController()
    const server = createServer((socket) => {
      abortDuringConnect.abort()
      socket.resume()
      socket.on('error', () => {})
    })
    await new Promise<void>((resolve) => server.listen(sockPath, resolve))
    try {
      await expect(
        spawnHostedProvider(
          {
            nonce: 'b'.repeat(64),
            path: sockPath,
            program: '/app/orca-provider-exec',
            args: [],
            cwd: '/tmp/work',
            env: {}
          },
          true,
          {
            policy: VALID_POLICY,
            signal: abortDuringConnect.signal,
            cache: new StorageAdmissionAttemptCache(),
            logger: () => {},
            adapter: {
              async evaluate() {
                return { status: 'admitted', canonicalRoots: VALID_ROOTS }
              }
            }
          }
        )
      ).rejects.toMatchObject({ code: 'canceled' })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('rethrows terminal storage admission denial in spawnSettlingUnanswered instead of returning unavailable', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client stub matching fields accessed by spawnSettlingUnanswered.
    const channel = {
      client: {
        getDaemonIdentity: () => ({ launchNonce: 'n1', pid: 42 }),
        getAuthenticatedConnectionGeneration: () => 1
      }
    } as never
    await expect(
      spawnSettlingUnanswered(channel, 'chat-1', async () => {
        throw new StorageAdmissionError(DENIED_DECISION)
      })
    ).rejects.toBeInstanceOf(StorageAdmissionError)
  })
})

describe('env-source tracking for inherited internal defaults', () => {
  const INHERITED_ENV = {
    TMPDIR: '/var/folders/qq/inherited/T',
    XDG_CACHE_HOME: '/Users/example/.cache',
    CARGO_TARGET_DIR: '/Users/example/target'
  }

  it('omits inherited TMPDIR, XDG_CACHE_HOME, and CARGO_TARGET_DIR, admits, and overwrites them at spawn', async () => {
    const seenPlans: StorageAdmissionPlan[] = []
    const result = await admitPtyLaunchOptions({
      route: 'pty-ipc',
      sessionId: 'env-inherited-1',
      launchAgent: 'claude',
      isResumeOrRestore: false,
      isManagedWorkspace: true,
      cwd: '/mnt/ext/workspace',
      env: { ...INHERITED_ENV },
      explicitEnvKeys: collectExplicitEnvKeys(undefined),
      evaluateOptions: {
        policy: VALID_POLICY,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate(plan) {
            seenPlans.push(plan)
            if (
              plan.outputDestinations.scratch ||
              plan.outputDestinations.cache ||
              plan.outputDestinations.build
            ) {
              return { status: 'denied', code: 'refused', safeReason: 'internal', terminal: true }
            }
            return { status: 'admitted', canonicalRoots: VALID_ROOTS }
          }
        }
      }
    })
    expect(seenPlans[0]?.outputDestinations).toEqual({ workspace: '/mnt/ext/workspace' })
    expect(result.decision?.status).toBe('admitted')
    expect(result.env.TMPDIR).toBe(VALID_ROOTS.scratch)
    expect(result.env.TMP).toBe(VALID_ROOTS.scratch)
    expect(result.env.TEMP).toBe(VALID_ROOTS.scratch)
    expect(result.env.XDG_CACHE_HOME).toBe(VALID_ROOTS.cache)
    expect(result.env.CARGO_TARGET_DIR).toBe(VALID_ROOTS.build)
  })

  it('forwards explicit internal TMPDIR, XDG_CACHE_HOME, and CARGO_TARGET_DIR so helper refuses them', async () => {
    const explicitCases: {
      env: Record<string, string>
      key: 'scratch' | 'cache' | 'build'
      expected: string
    }[] = [
      { env: { TMPDIR: '/tmp/internal-out' }, key: 'scratch', expected: '/tmp/internal-out' },
      {
        env: { XDG_CACHE_HOME: '/Users/example/.cache' },
        key: 'cache',
        expected: '/Users/example/.cache'
      },
      { env: { CARGO_TARGET_DIR: '/tmp/cargo-out' }, key: 'build', expected: '/tmp/cargo-out' }
    ]
    for (const [index, testCase] of explicitCases.entries()) {
      const seenPlans: StorageAdmissionPlan[] = []
      await expect(
        admitPtyLaunchOptions({
          route: 'pty-ipc',
          sessionId: `env-explicit-${index}`,
          launchAgent: 'claude',
          isResumeOrRestore: false,
          isManagedWorkspace: true,
          cwd: '/mnt/ext/workspace',
          env: { ...INHERITED_ENV, ...testCase.env },
          explicitEnvKeys: collectExplicitEnvKeys(testCase.env),
          evaluateOptions: {
            policy: VALID_POLICY,
            cache: new StorageAdmissionAttemptCache(),
            logger: () => {},
            adapter: {
              async evaluate(plan) {
                seenPlans.push(plan)
                return {
                  status: 'denied',
                  code: 'refused',
                  safeReason: 'internal_explicit',
                  terminal: true
                }
              }
            }
          }
        })
      ).rejects.toBeInstanceOf(StorageAdmissionError)
      expect(seenPlans[0]?.outputDestinations).toEqual({
        workspace: '/mnt/ext/workspace',
        [testCase.key]: testCase.expected
      })
    }
  })

  it('handles mixed inherited + explicit and explicit external paths accurately', () => {
    expect(
      collectKnownOutputDestinations(
        '/mnt/ext/workspace',
        { ...INHERITED_ENV, XDG_CACHE_HOME: '/tmp/explicit-cache' },
        ['XDG_CACHE_HOME']
      )
    ).toEqual({
      workspace: '/mnt/ext/workspace',
      cache: '/tmp/explicit-cache'
    })
    expect(
      collectKnownOutputDestinations(
        '/mnt/ext/workspace',
        { ...INHERITED_ENV, TMPDIR: '/Volumes/Ext/tmp' },
        ['TMPDIR']
      )
    ).toEqual({
      workspace: '/mnt/ext/workspace',
      scratch: '/Volumes/Ext/tmp'
    })
  })

  it('tracks explicit env keys through createProviderSpawnSpec and overwrites omitted defaults on admit', () => {
    const spec = createProviderSpawnSpec(
      {
        command: 'claude',
        args: [],
        cwd: '/mnt/ext/workspace',
        env: { XDG_CACHE_HOME: '/Volumes/Ext/cache' }
      },
      INHERITED_ENV,
      'darwin',
      { ownerExecutable: '/app/orca-provider-exec' }
    )
    expect(spec.explicitEnvKeys).toEqual(['XDG_CACHE_HOME'])
    const plan = buildProviderStorageAdmissionPlan(spec, 'provider-direct', {
      attemptId: 'provider-env-source-1',
      agent: 'claude'
    })
    expect(plan.outputDestinations).toEqual({
      workspace: '/mnt/ext/workspace',
      cache: '/Volumes/Ext/cache'
    })
    const applied = applyStorageAdmissionToSpec(spec, {
      status: 'admitted',
      attemptId: plan.attemptId,
      executionIdentity: plan.executionIdentity,
      launchClass: plan.launchClass,
      route: plan.route,
      agent: plan.agent,
      outputPlanDigest: computeOutputPlanDigest(plan),
      canonicalCwd: '/mnt/ext/workspace',
      canonicalRoots: VALID_ROOTS,
      envPatch: {
        TMPDIR: VALID_ROOTS.scratch,
        TMP: VALID_ROOTS.scratch,
        TEMP: VALID_ROOTS.scratch,
        XDG_CACHE_HOME: VALID_ROOTS.cache,
        CARGO_TARGET_DIR: VALID_ROOTS.build
      },
      decidedAtMs: 0,
      monotonicExpiresAtMs: performance.now() + 5_000
    })
    expect(applied.env.TMPDIR).toBe(VALID_ROOTS.scratch)
    expect(applied.env.XDG_CACHE_HOME).toBe(VALID_ROOTS.cache)
    expect(applied.env.CARGO_TARGET_DIR).toBe(VALID_ROOTS.build)
  })

  it('overwrites all default output keys under custom/empty policy envMappings and win32 case aliases', async () => {
    const customPolicy: StorageAdmissionHostPolicy = {
      ...VALID_POLICY,
      envMappings: { scratch: ['MY_SCRATCH'], cache: [], build: ['MY_BUILD'] }
    }
    const seenPlans: StorageAdmissionPlan[] = []
    const result = await admitPtyLaunchOptions({
      route: 'pty-ipc',
      sessionId: 'env-custom-mappings-1',
      launchAgent: 'claude',
      isResumeOrRestore: false,
      isManagedWorkspace: true,
      cwd: '/mnt/ext/workspace',
      env: { ...INHERITED_ENV },
      explicitEnvKeys: [],
      evaluateOptions: {
        policy: customPolicy,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate(plan) {
            seenPlans.push(plan)
            return { status: 'admitted', canonicalRoots: VALID_ROOTS }
          }
        }
      }
    })
    expect(seenPlans[0]?.outputDestinations).toEqual({ workspace: '/mnt/ext/workspace' })
    expect(result.env.TMPDIR).toBe(VALID_ROOTS.scratch)
    expect(result.env.TMP).toBe(VALID_ROOTS.scratch)
    expect(result.env.TEMP).toBe(VALID_ROOTS.scratch)
    expect(result.env.XDG_CACHE_HOME).toBe(VALID_ROOTS.cache)
    expect(result.env.CARGO_TARGET_DIR).toBe(VALID_ROOTS.build)
    expect(result.env.CARGO_BUILD_BUILD_DIR).toBe(VALID_ROOTS.build)
    expect(result.env.MY_SCRATCH).toBe(VALID_ROOTS.scratch)
    expect(result.env.MY_BUILD).toBe(VALID_ROOTS.build)

    // Verify win32 case-alias replacement removes differently-cased stale internal keys.
    const winMerged = mergeCanonicalEnvPatch(
      {
        tmpdir: 'C:\\internal\\tmp',
        Temp: 'C:\\internal\\temp',
        xdg_cache_home: 'C:\\internal\\cache',
        cargo_target_dir: 'C:\\internal\\target'
      },
      {
        TMPDIR: 'D:\\ext\\scratch',
        TMP: 'D:\\ext\\scratch',
        TEMP: 'D:\\ext\\scratch',
        XDG_CACHE_HOME: 'D:\\ext\\cache',
        CARGO_TARGET_DIR: 'D:\\ext\\build'
      },
      'win32'
    )
    expect(winMerged).toEqual({
      TMPDIR: 'D:\\ext\\scratch',
      TMP: 'D:\\ext\\scratch',
      TEMP: 'D:\\ext\\scratch',
      XDG_CACHE_HOME: 'D:\\ext\\cache',
      CARGO_TARGET_DIR: 'D:\\ext\\build'
    })
  })

  it('resolves explicit Windows case aliases case-insensitively while keeping POSIX case-sensitive', () => {
    const winEnv = {
      tmpdir: 'C:\\internal\\tmp',
      Temp: 'C:\\internal\\temp',
      xdg_cache_home: 'C:\\internal\\cache',
      cargo_target_dir: 'C:\\internal\\target'
    }
    expect(
      collectKnownOutputDestinations(
        'D:\\ext\\workspace',
        winEnv,
        collectExplicitEnvKeys(winEnv, undefined, 'win32'),
        {
          platform: 'win32'
        }
      )
    ).toEqual({
      workspace: 'D:\\ext\\workspace',
      build: 'C:\\internal\\target',
      cache: 'C:\\internal\\cache',
      scratch: 'C:\\internal\\temp'
    })
    expect(
      collectKnownOutputDestinations(
        '/mnt/ext/workspace',
        { tmpdir: '/internal/lower' },
        ['tmpdir'],
        {
          platform: 'darwin'
        }
      )
    ).toEqual({ workspace: '/mnt/ext/workspace' })
  })

  it('preserves explicitEnvKeys provenance through providerRelaySpawnSpec and buildProviderRelaySpawnArgs', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client stub matching fields accessed by providerRelaySpawnSpec.
    const client = {
      getDaemonIdentity: () => ({
        providerRelay: true,
        entryPath: '/app/daemon-entry.js'
      })
    } as unknown as DaemonClient

    const inheritedOnlySpec = providerRelaySpawnSpec(
      { command: 'claude', args: [], cwd: '/mnt/ext/workspace' },
      client,
      '1.4.329',
      { inheritedEnv: INHERITED_ENV }
    )
    expect(inheritedOnlySpec).not.toBeNull()
    expect(inheritedOnlySpec?.explicitEnvKeys).toEqual([])
    const relayAdmission = await admitProviderRelaySpec(
      inheritedOnlySpec!,
      'chat-env-1',
      'claude',
      {
        evaluateOptions: {
          policy: VALID_POLICY,
          cache: new StorageAdmissionAttemptCache(),
          logger: () => {},
          adapter: {
            async evaluate(plan) {
              expect(plan.outputDestinations).toEqual({ workspace: '/mnt/ext/workspace' })
              return { status: 'admitted', canonicalRoots: VALID_ROOTS }
            }
          }
        }
      }
    )
    const [reconstructedLaunch, reconstructedOpts] = buildProviderRelaySpawnArgs(
      inheritedOnlySpec!,
      'darwin',
      undefined,
      relayAdmission
    )
    expect(reconstructedLaunch.explicitEnvKeys).toEqual([])
    const reconstructedSpec = createProviderSpawnSpec(
      reconstructedLaunch,
      reconstructedOpts.inheritedEnv ?? {},
      'darwin',
      { ownerExecutable: reconstructedOpts.ownerExecutable }
    )
    expect(reconstructedSpec.explicitEnvKeys).toEqual([])
    const reused = resolvePreAdmittedProviderSpec(
      reconstructedSpec,
      'provider-relay',
      relayAdmission
    )
    expect(reused.policyActive).toBe(false)
    expect(reused.spec.env.TMPDIR).toBe(VALID_ROOTS.scratch)

    const explicitTmpSpec = providerRelaySpawnSpec(
      {
        command: 'claude',
        args: [],
        cwd: '/mnt/ext/workspace',
        env: { TMPDIR: '/tmp/internal-out' }
      },
      client,
      '1.4.329',
      { inheritedEnv: INHERITED_ENV }
    )
    expect(explicitTmpSpec?.explicitEnvKeys).toEqual(['TMPDIR'])
    expect(
      collectKnownOutputDestinations(
        explicitTmpSpec!.cwd,
        explicitTmpSpec!.env,
        explicitTmpSpec!.explicitEnvKeys
      )
    ).toEqual({ workspace: '/mnt/ext/workspace', scratch: '/tmp/internal-out' })
  })

  it('runs async prepareOwnerScope with admission-patched env on policy-active path and fails closed on expiry/abort/reject/host-cap', async () => {
    const admitOpts = (
      attemptId: string,
      extra: { deadlineMs?: number; signal?: AbortSignal; policy?: StorageAdmissionHostPolicy } = {}
    ) => ({
      attemptId,
      ...(extra.deadlineMs !== undefined ? { deadlineMs: extra.deadlineMs } : {}),
      ...(extra.signal ? { signal: extra.signal } : {}),
      evaluateOptions: {
        policy: extra.policy ?? VALID_POLICY,
        cache: new StorageAdmissionAttemptCache(),
        logger: () => {},
        adapter: {
          async evaluate() {
            return { status: 'admitted' as const, canonicalRoots: VALID_ROOTS }
          }
        }
      }
    })
    const waitErr = (child: { once(ev: 'error', cb: (err: Error) => void): unknown }) =>
      new Promise<Error>((resolve) => child.once('error', resolve))
    const seenEnvs: Record<string, string | undefined>[] = []
    const wrappedPrograms: string[] = []
    const spawnImpl = vi.fn(() => {
      throw new Error('stop-after-scope')
    })
    try {
      installProviderOwnerScope(null, async (env) => {
        seenEnvs.push({ TMPDIR: env.TMPDIR, XDG_CACHE_HOME: env.XDG_CACHE_HOME })
        return (file, args, scopedEnv) => {
          wrappedPrograms.push(file)
          return { file: '/usr/bin/systemd-run', args: ['--scope', file, ...args], env: scopedEnv }
        }
      })
      const okChild = spawnProviderProcess(
        makeProviderSpec({ env: {} }),
        spawnImpl,
        false,
        undefined,
        admitOpts('scope-ok-1')
      )
      expect((await waitErr(okChild)).message).toBe('stop-after-scope')
      expect(seenEnvs[0]).toEqual({
        TMPDIR: VALID_ROOTS.scratch,
        XDG_CACHE_HOME: VALID_ROOTS.cache
      })
      expect(wrappedPrograms).toEqual(['/app/orca-provider-exec'])
      expect(spawnImpl).toHaveBeenCalledTimes(1)

      const abortController = new AbortController()
      const spawnImplAborted = vi.fn()
      installProviderOwnerScope(null, async () => {
        abortController.abort()
        return (file, args, scopedEnv) => ({ file, args, env: scopedEnv })
      })
      const abortErr = await waitErr(
        spawnProviderProcess(
          makeProviderSpec({ env: {} }),
          spawnImplAborted,
          false,
          undefined,
          admitOpts('scope-abort-1', { signal: abortController.signal })
        )
      )
      expect(abortErr).toBeInstanceOf(StorageAdmissionError)
      expect(abortErr.message).toContain('canceled')
      expect(spawnImplAborted).not.toHaveBeenCalled()

      const spawnImplExpired = vi.fn()
      installProviderOwnerScope(null, async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        return (file, args, scopedEnv) => ({ file, args, env: scopedEnv })
      })
      const expireErr = await waitErr(
        spawnProviderProcess(
          makeProviderSpec({ env: {} }),
          spawnImplExpired,
          false,
          undefined,
          admitOpts('scope-expire-1', { deadlineMs: 30 })
        )
      )
      expect(expireErr).toBeInstanceOf(StorageAdmissionError)
      expect(expireErr.message).toContain('deadline_exceeded')
      expect(spawnImplExpired).not.toHaveBeenCalled()

      const spawnImplRejected = vi.fn()
      installProviderOwnerScope(null, async () => {
        throw new Error('scope-prep-boom')
      })
      const rejectErr = await waitErr(
        spawnProviderProcess(
          makeProviderSpec({ env: {} }),
          spawnImplRejected,
          false,
          undefined,
          admitOpts('scope-reject-1', { deadlineMs: 5_000 })
        )
      )
      expect(rejectErr.message).toBe('scope-prep-boom')
      expect(spawnImplRejected).not.toHaveBeenCalled()

      vi.useFakeTimers()
      try {
        const spawnImplHostCap = vi.fn()
        let preparerStarted!: () => void
        const startedPromise = new Promise<void>((resolve) => {
          preparerStarted = resolve
        })
        installProviderOwnerScope(null, () => {
          preparerStarted()
          return new Promise(() => {})
        })
        const hostCapErrPromise = waitErr(
          spawnProviderProcess(
            makeProviderSpec({ env: {} }),
            spawnImplHostCap,
            false,
            undefined,
            admitOpts('scope-host-cap-1', {
              deadlineMs: 60_000,
              policy: { ...VALID_POLICY, deadlineMs: 60_000 }
            })
          )
        )
        await startedPromise
        await vi.advanceTimersByTimeAsync(10_000)
        expect((await hostCapErrPromise).message).toContain('scope preparation timed out')
        expect(spawnImplHostCap).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }

      const spawnImplUnwrapped = vi.fn(() => {
        throw new Error('stop-after-explicit-undefined')
      })
      installProviderOwnerScope(null, async () => undefined)
      const unwrappedErr = await waitErr(
        spawnProviderProcess(
          makeProviderSpec({ env: {} }),
          spawnImplUnwrapped,
          false,
          undefined,
          admitOpts('scope-explicit-undef-1', { deadlineMs: 5_000 })
        )
      )
      expect(unwrappedErr.message).toBe('stop-after-explicit-undefined')
      expect(spawnImplUnwrapped).toHaveBeenCalledTimes(1)
    } finally {
      installProviderOwnerScope(null)
    }
  })
})
