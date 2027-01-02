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
  buildProviderStorageAdmissionPlan,
  computeOutputPlanDigest,
  createDeniedDecision,
  currentExecutionIdentity,
  resetStorageAdmissionPolicyCacheForTests,
  resolvePreAdmittedProviderSpec,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionHostPolicy
} from './index'
import { spawnProviderProcess } from '../provider-process/provider-process-spawn'
import type { ProviderSpawnSpec } from '../provider-process/provider-process-supervisor'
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
