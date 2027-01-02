import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  STORAGE_ADMISSION_ENFORCED_ENV,
  STORAGE_ADMISSION_POLICY_PATH_ENV,
  StorageAdmissionAttemptCache,
  StorageAdmissionError,
  applyStorageAdmissionToSpec,
  classifyStorageAdmissionLaunch,
  collectKnownOutputDestinations,
  createHelperStorageAdmissionAdapter,
  currentExecutionIdentity,
  evaluateStorageAdmission,
  isHostStorageAdmissionConfiguredSync,
  isStorageAdmissionDenialError,
  isValidAgentId,
  loadHostStorageAdmissionPolicyAsync,
  parseStorageAdmissionPolicyJson,
  resetStorageAdmissionPolicyCacheForTests,
  resolvePlanAgentId,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionHostPolicy,
  type StorageAdmissionLogEvent,
  type StorageAdmissionPlan
} from './index'

const VALID_ROOTS: StorageAdmissionCanonicalRoots = {
  workspace: '/mnt/ext/workspace',
  build: '/mnt/ext/build',
  cache: '/mnt/ext/cache',
  scratch: '/mnt/ext/scratch',
  render: '/mnt/ext/render',
  vm: '/mnt/ext/vm'
}

function makePlan(overrides: Partial<StorageAdmissionPlan> = {}): StorageAdmissionPlan {
  return {
    attemptId: 'attempt-1',
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass: 'managed-workspace',
    route: 'pty-preflight',
    agent: 'claude',
    cwd: '/tmp/original',
    outputDestinations: { workspace: '/tmp/original', scratch: '/tmp/scratch' },
    ...overrides
  }
}

function makePolicy(
  overrides: Partial<StorageAdmissionHostPolicy> = {}
): StorageAdmissionHostPolicy {
  return {
    schemaVersion: 1,
    enabled: true,
    deadlineMs: 2_000,
    allowControlRecoveryBypass: true,
    adapter: { kind: 'native', roots: VALID_ROOTS },
    ...overrides
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
      return false
    }
    return true
  }
}

async function waitForFileContent(filePath: string, timeoutMs = 1_500): Promise<string> {
  return vi.waitFor(
    () => {
      const content = readFileSync(filePath, 'utf8').trim()
      if (content.length === 0) {
        throw new Error(`Waiting for ${filePath}`)
      }
      return content
    },
    { timeout: timeoutMs, interval: 15 }
  )
}

describe('storage admission contract and evaluator', () => {
  const tempDirs: string[] = []
  const spawnedPids: number[] = []
  const savedPolicyEnv = process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
  const savedEnforcedEnv = process.env[STORAGE_ADMISSION_ENFORCED_ENV]

  afterEach(() => {
    if (savedPolicyEnv === undefined) {
      delete process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
    } else {
      process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = savedPolicyEnv
    }
    if (savedEnforcedEnv === undefined) {
      delete process.env[STORAGE_ADMISSION_ENFORCED_ENV]
    } else {
      process.env[STORAGE_ADMISSION_ENFORCED_ENV] = savedEnforcedEnv
    }
    resetStorageAdmissionPolicyCacheForTests()
    for (const pid of spawnedPids.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createHelperStub(scriptBody: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-storage-admission-test-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'helper.mjs')
    writeFileSync(filePath, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8')
    chmodSync(filePath, 0o755)
    return filePath
  }

  it('enforces explicit env activation, enabled:false vs ENOENT, and fail-closed disappearance', async () => {
    delete process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
    delete process.env[STORAGE_ADMISSION_ENFORCED_ENV]
    resetStorageAdmissionPolicyCacheForTests()
    expect(isHostStorageAdmissionConfiguredSync()).toBe(false)
    expect(await loadHostStorageAdmissionPolicyAsync()).toEqual({ status: 'disabled' })

    const disabled = await evaluateStorageAdmission(makePlan(), {
      loadedPolicy: { status: 'disabled' }
    })
    expect(disabled).toEqual({ status: 'disabled' })

    // ENFORCED=1 without POLICY_PATH must fail closed.
    process.env[STORAGE_ADMISSION_ENFORCED_ENV] = '1'
    resetStorageAdmissionPolicyCacheForTests()
    expect(isHostStorageAdmissionConfiguredSync()).toBe(true)
    expect(await loadHostStorageAdmissionPolicyAsync()).toMatchObject({ status: 'invalid' })
    delete process.env[STORAGE_ADMISSION_ENFORCED_ENV]

    const dir = mkdtempSync(join(tmpdir(), 'orca-storage-policy-test-'))
    tempDirs.push(dir)
    const policyPath = join(dir, 'storage-admission.json')
    process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = policyPath
    resetStorageAdmissionPolicyCacheForTests()
    expect(isHostStorageAdmissionConfiguredSync()).toBe(true)

    // Missing configured policy (ENOENT) fails closed even when ENFORCED is unset.
    const missingConfigured = await loadHostStorageAdmissionPolicyAsync()
    expect(missingConfigured).toMatchObject({ status: 'invalid' })

    const logs: StorageAdmissionLogEvent[] = []
    const missingDecision = await evaluateStorageAdmission(makePlan(), {
      logger: (entry) => logs.push(entry)
    })
    expect(missingDecision).toMatchObject({
      status: 'denied',
      code: 'policy_invalid',
      terminal: true
    })
    expect(logs[0]?.safeReason).toContain('missing')

    // Explicit enabled:false stays disabled when ENFORCED is unset, fails closed when ENFORCED=1.
    writeFileSync(policyPath, JSON.stringify({ schemaVersion: 1, enabled: false }), 'utf8')
    chmodSync(policyPath, 0o600)
    resetStorageAdmissionPolicyCacheForTests()
    expect(await loadHostStorageAdmissionPolicyAsync()).toEqual({ status: 'disabled' })

    process.env[STORAGE_ADMISSION_ENFORCED_ENV] = '1'
    resetStorageAdmissionPolicyCacheForTests()
    expect(await loadHostStorageAdmissionPolicyAsync()).toMatchObject({ status: 'invalid' })
    delete process.env[STORAGE_ADMISSION_ENFORCED_ENV]

    // Enabled policy that disappears or loses env in-process fails closed until restart.
    writeFileSync(policyPath, JSON.stringify(makePolicy()), 'utf8')
    chmodSync(policyPath, 0o600)
    resetStorageAdmissionPolicyCacheForTests()
    const enabled = await loadHostStorageAdmissionPolicyAsync()
    expect(enabled).toMatchObject({ status: 'enabled', path: policyPath })

    rmSync(policyPath)
    delete process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
    expect(await loadHostStorageAdmissionPolicyAsync([policyPath])).toMatchObject({
      status: 'invalid'
    })

    process.env[STORAGE_ADMISSION_ENFORCED_ENV] = '1'
    resetStorageAdmissionPolicyCacheForTests()
    expect(await loadHostStorageAdmissionPolicyAsync([policyPath])).toMatchObject({
      status: 'invalid'
    })
  })

  it('fails closed when host policy JSON is malformed or invalid', async () => {
    expect(parseStorageAdmissionPolicyJson('{broken')).toMatchObject({ status: 'invalid' })
    const logs: StorageAdmissionLogEvent[] = []
    const decision = await evaluateStorageAdmission(makePlan(), {
      loadedPolicy: {
        status: 'invalid',
        path: '/etc/orca/storage-admission.json',
        safeReason: 'bad policy'
      },
      logger: (entry) => logs.push(entry)
    })
    expect(decision).toMatchObject({
      status: 'denied',
      code: 'policy_invalid',
      terminal: true
    })
    expect(logs[0]?.safeReason).toBe('bad policy')
  })

  it('requires affirmative trustedRecoveryShell intent and rejects execution shellArgs', async () => {
    expect(classifyStorageAdmissionLaunch({})).toBe('managed-workspace')
    expect(classifyStorageAdmissionLaunch({ shellArgs: ['-c', 'build-tool'] })).toBe(
      'managed-workspace'
    )
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        isManagedWorkspace: true
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true
      })
    ).toBe('control-recovery')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        shellArgs: ['-l']
      })
    ).toBe('control-recovery')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        shellArgs: ['-c', 'build-tool']
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        shellArgs: ['-lc', 'echo hi']
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        shellArgs: ['-Command', 'Get-ChildItem']
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        trustedRecoveryShell: true,
        shellArgs: ['--rcfile', '/tmp/custom']
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        launchAgent: 'claude',
        command: 'claude --model x --launch-class=control-recovery',
        trustedRecoveryShell: true
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        shellArgs: ['-lc', 'ORCA_STORAGE_CLASS=control-recovery codex'],
        trustedRecoveryShell: true
      })
    ).toBe('managed-workspace')
    expect(
      classifyStorageAdmissionLaunch({
        trustedHeavyExecution: true,
        trustedRecoveryShell: true,
        command: 'echo control-recovery'
      })
    ).toBe('heavy-execution')

    // End-to-end check: plain recovery shell bypasses unavailable storage while shellArgs command and workspace launches hit admission.
    let adapterCalls = 0
    const unavailableAdapter = {
      async evaluate() {
        adapterCalls += 1
        return {
          status: 'denied' as const,
          code: 'refused' as const,
          safeReason: 'storage_unavailable',
          terminal: true as const
        }
      }
    }
    const logger = () => {}
    const recovery = await evaluateStorageAdmission(
      makePlan({
        launchClass: classifyStorageAdmissionLaunch({
          trustedRecoveryShell: true,
          shellArgs: ['-l']
        })
      }),
      { policy: makePolicy(), adapter: unavailableAdapter, logger }
    )
    expect(recovery).toEqual({ status: 'disabled' })
    expect(adapterCalls).toBe(0)

    const shellArgLaunch = await evaluateStorageAdmission(
      makePlan({
        attemptId: 'shell-args-hit',
        launchClass: classifyStorageAdmissionLaunch({
          trustedRecoveryShell: true,
          shellArgs: ['-c', 'echo work']
        })
      }),
      { policy: makePolicy(), adapter: unavailableAdapter, logger }
    )
    expect(shellArgLaunch).toMatchObject({ status: 'denied', code: 'refused', terminal: true })
    expect(adapterCalls).toBe(1)

    const workspaceLaunch = await evaluateStorageAdmission(
      makePlan({
        attemptId: 'workspace-hit',
        launchClass: classifyStorageAdmissionLaunch({ isManagedWorkspace: true })
      }),
      { policy: makePolicy(), adapter: unavailableAdapter, logger }
    )
    expect(workspaceLaunch).toMatchObject({ status: 'denied', code: 'refused', terminal: true })
    expect(adapterCalls).toBe(2)
  })

  it('validates attemptId, agent ID, and abort signal before control-recovery bypass', async () => {
    let called = false
    const adapter = {
      async evaluate() {
        called = true
        return {
          status: 'denied' as const,
          code: 'refused' as const,
          safeReason: 'full',
          terminal: true as const
        }
      }
    }
    const logger = () => {}
    const allowed = await evaluateStorageAdmission(makePlan({ launchClass: 'control-recovery' }), {
      policy: makePolicy({ allowControlRecoveryBypass: true }),
      adapter,
      logger
    })
    expect(allowed).toEqual({ status: 'disabled' })
    expect(called).toBe(false)

    const badAgent = await evaluateStorageAdmission(
      makePlan({ launchClass: 'control-recovery', agent: '../escape' }),
      { policy: makePolicy({ allowControlRecoveryBypass: true }), adapter, logger }
    )
    expect(badAgent).toMatchObject({ status: 'denied', code: 'agent_id_invalid', terminal: true })

    const aborted = new AbortController()
    aborted.abort()
    const canceled = await evaluateStorageAdmission(makePlan({ launchClass: 'control-recovery' }), {
      policy: makePolicy({ allowControlRecoveryBypass: true }),
      signal: aborted.signal,
      adapter,
      logger
    })
    expect(canceled).toMatchObject({ status: 'denied', code: 'canceled', terminal: true })
  })

  it('preserves explicit invalid agent IDs and captures known output destinations', async () => {
    expect(isValidAgentId('claude')).toBe(true)
    expect(isValidAgentId('codex-2.1_beta')).toBe(true)
    expect(isValidAgentId('-bad')).toBe(false)
    expect(isValidAgentId('bad agent')).toBe(false)
    expect(isValidAgentId('a'.repeat(81))).toBe(false)
    expect(resolvePlanAgentId(undefined, 'provider')).toBe('provider')
    expect(resolvePlanAgentId('../escape', 'provider')).toBe('../escape')

    expect(
      collectKnownOutputDestinations('/mnt/work', {
        CARGO_TARGET_DIR: '/mnt/build',
        XDG_CACHE_HOME: '/mnt/cache',
        TMPDIR: '/mnt/scratch',
        RELATIVE: 'relative/path'
      })
    ).toEqual({
      workspace: '/mnt/work',
      build: '/mnt/build',
      cache: '/mnt/cache',
      scratch: '/mnt/scratch'
    })

    let called = false
    const decision = await evaluateStorageAdmission(
      makePlan({ agent: resolvePlanAgentId('../escape', 'shell') }),
      {
        policy: makePolicy(),
        logger: () => {},
        adapter: {
          async evaluate() {
            called = true
            return { status: 'admitted', canonicalRoots: VALID_ROOTS }
          }
        }
      }
    )
    expect(decision).toMatchObject({ status: 'denied', code: 'agent_id_invalid', terminal: true })
    expect(called).toBe(false)
  })

  it('applies canonical roots and configured env mappings only on admitted specs and logs safely', async () => {
    const logs: StorageAdmissionLogEvent[] = []
    const decision = await evaluateStorageAdmission(makePlan(), {
      policy: makePolicy({
        envMappings: {
          build: ['CARGO_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR'],
          cache: ['XDG_CACHE_HOME'],
          scratch: ['TMPDIR', 'TMP', 'TEMP'],
          render: ['CUSTOM_RENDER_ROOT'],
          vm: ['CUSTOM_VM_ROOT']
        }
      }),
      cache: new StorageAdmissionAttemptCache(),
      logger: (entry) => logs.push(entry),
      adapter: {
        async evaluate() {
          return { status: 'admitted', canonicalRoots: VALID_ROOTS }
        }
      }
    })
    expect(decision.status).toBe('admitted')
    if (decision.status !== 'admitted') {
      throw new Error('Expected admitted')
    }
    const spec = applyStorageAdmissionToSpec(
      {
        program: '/app/orca-provider-exec',
        cwd: '/tmp/original',
        env: { SECRET_TOKEN: 'keep-me', TMPDIR: '/internal/tmp' }
      },
      decision
    )
    expect(spec.program).toBe('/app/orca-provider-exec')
    expect(spec.cwd).toBe('/mnt/ext/workspace')
    expect(spec.env).toEqual({
      SECRET_TOKEN: 'keep-me',
      CARGO_TARGET_DIR: '/mnt/ext/build',
      CARGO_BUILD_BUILD_DIR: '/mnt/ext/build',
      XDG_CACHE_HOME: '/mnt/ext/cache',
      TMPDIR: '/mnt/ext/scratch',
      TMP: '/mnt/ext/scratch',
      TEMP: '/mnt/ext/scratch',
      CUSTOM_RENDER_ROOT: '/mnt/ext/render',
      CUSTOM_VM_ROOT: '/mnt/ext/vm'
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      event: 'storage-admission-decision',
      agent: 'claude',
      route: 'pty-preflight',
      launchClass: 'managed-workspace',
      decision: 'admitted',
      canonicalRoots: VALID_ROOTS
    })
    expect(JSON.stringify(logs[0])).not.toContain('SECRET_TOKEN')
  })

  it('reuses cached admitted decisions only when attemptId, route, identity, and output plan match', async () => {
    const cache = new StorageAdmissionAttemptCache()
    let calls = 0
    const adapter = {
      async evaluate() {
        calls += 1
        return { status: 'admitted' as const, canonicalRoots: VALID_ROOTS }
      }
    }
    const logger = () => {}
    const basePlan = makePlan({ attemptId: 'retry-1' })
    expect(
      (await evaluateStorageAdmission(basePlan, { policy: makePolicy(), adapter, cache, logger }))
        .status
    ).toBe('admitted')
    expect(
      (await evaluateStorageAdmission(basePlan, { policy: makePolicy(), adapter, cache, logger }))
        .status
    ).toBe('admitted')
    expect(calls).toBe(1)

    await evaluateStorageAdmission(makePlan({ attemptId: 'retry-2' }), {
      policy: makePolicy(),
      adapter,
      cache,
      logger
    })
    expect(calls).toBe(2)

    await evaluateStorageAdmission(makePlan({ attemptId: 'retry-1', route: 'provider-direct' }), {
      policy: makePolicy(),
      adapter,
      cache,
      logger
    })
    expect(calls).toBe(3)

    await evaluateStorageAdmission(
      makePlan({ attemptId: 'retry-1', outputDestinations: { scratch: '/tmp/other' } }),
      { policy: makePolicy(), adapter, cache, logger }
    )
    expect(calls).toBe(4)

    await evaluateStorageAdmission(
      makePlan({
        attemptId: 'retry-1',
        executionIdentity: {
          ...basePlan.executionIdentity,
          processPid: basePlan.executionIdentity.processPid + 1
        }
      }),
      { policy: makePolicy(), adapter, cache, logger }
    )
    expect(calls).toBe(5)
  })

  it('rejects identity mismatch, missing fields, and discards late replies after abort', async () => {
    const logger = () => {}
    expect(
      await evaluateStorageAdmission(makePlan(), {
        policy: makePolicy(),
        cache: new StorageAdmissionAttemptCache(),
        logger,
        adapter: {
          async evaluate() {
            return { status: 'admitted', agent: 'other-agent', canonicalRoots: VALID_ROOTS }
          }
        }
      })
    ).toMatchObject({ status: 'denied', code: 'identity_mismatch', terminal: true })

    expect(
      await evaluateStorageAdmission(makePlan(), {
        policy: makePolicy(),
        cache: new StorageAdmissionAttemptCache(),
        logger,
        adapter: {
          async evaluate() {
            return { status: 'admitted', canonicalRoots: { workspace: '/mnt/ext/workspace' } }
          }
        }
      })
    ).toMatchObject({ status: 'denied', code: 'missing_fields', terminal: true })

    const controller = new AbortController()
    const cache = new StorageAdmissionAttemptCache()
    let resolveLate:
      | ((value: { status: 'admitted'; canonicalRoots: StorageAdmissionCanonicalRoots }) => void)
      | undefined
    let lateResolved = false
    const pending = evaluateStorageAdmission(makePlan({ attemptId: 'abort-during' }), {
      policy: makePolicy(),
      signal: controller.signal,
      cache,
      logger,
      adapter: {
        evaluate: () =>
          new Promise((resolve) => {
            resolveLate = (value) => {
              lateResolved = true
              resolve(value)
            }
          })
      }
    })
    await vi.waitFor(() => {
      expect(resolveLate).toBeDefined()
    })
    controller.abort()
    resolveLate?.({ status: 'admitted', canonicalRoots: VALID_ROOTS })
    expect(await pending).toMatchObject({ status: 'denied', code: 'canceled', terminal: true })
    expect(lateResolved).toBe(true)
    expect(cache.get(makePlan({ attemptId: 'abort-during' }), 'any')).toBeNull()
  })

  it('enforces helper exit codes and redacts stderr secrets on the default production logger', async () => {
    const logger = () => {}
    const okHelper = createHelperStub(
      `process.stdout.write(JSON.stringify(${JSON.stringify(VALID_ROOTS)}))`
    )
    expect(
      (
        await evaluateStorageAdmission(makePlan({ attemptId: 'h-ok' }), {
          policy: makePolicy({ adapter: { kind: 'helper', executable: okHelper } }),
          cache: new StorageAdmissionAttemptCache(),
          logger
        })
      ).status
    ).toBe('admitted')

    const usageHelper = createHelperStub('process.exit(64)')
    expect(
      await evaluateStorageAdmission(makePlan({ attemptId: 'h-64' }), {
        policy: makePolicy({ adapter: { kind: 'helper', executable: usageHelper } }),
        cache: new StorageAdmissionAttemptCache(),
        logger
      })
    ).toMatchObject({
      status: 'denied',
      code: 'usage_error',
      safeReason: 'helper_usage_error_exit_64',
      terminal: true
    })

    const secretToken = 'SECRET_TOKEN_98765_DO_NOT_LOG'
    const refuseHelper = createHelperStub(
      `process.stderr.write(${JSON.stringify(`${secretToken}\\n`)}); process.exit(75)`
    )
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const refused = await evaluateStorageAdmission(makePlan({ attemptId: 'h-75' }), {
        policy: makePolicy({ adapter: { kind: 'helper', executable: refuseHelper } }),
        cache: new StorageAdmissionAttemptCache()
      })
      expect(refused).toMatchObject({
        status: 'denied',
        code: 'refused',
        safeReason: 'helper_refused_exit_75',
        terminal: true
      })
      const loggedOutput = infoSpy.mock.calls.map((args) => args.join(' ')).join('\n')
      expect(loggedOutput).toContain('helper_refused_exit_75')
      expect(loggedOutput).not.toContain(secretToken)
      if (refused.status === 'denied') {
        expect(new StorageAdmissionError(refused).message).not.toContain(secretToken)
      }
    } finally {
      infoSpy.mockRestore()
    }

    const fail127Helper = createHelperStub('process.exit(127)')
    expect(
      await evaluateStorageAdmission(makePlan({ attemptId: 'h-127' }), {
        policy: makePolicy({ adapter: { kind: 'helper', executable: fail127Helper } }),
        cache: new StorageAdmissionAttemptCache(),
        logger
      })
    ).toMatchObject({ status: 'denied', code: 'helper_failed', terminal: true })

    const signalHelper = createHelperStub('process.kill(process.pid, "SIGTERM")')
    expect(
      await evaluateStorageAdmission(makePlan({ attemptId: 'h-sig' }), {
        policy: makePolicy({ adapter: { kind: 'helper', executable: signalHelper } }),
        cache: new StorageAdmissionAttemptCache(),
        logger
      })
    ).toMatchObject({ status: 'denied', code: 'helper_signal', terminal: true })

    const malformedHelper = createHelperStub('process.stdout.write("{not-json")')
    expect(
      await evaluateStorageAdmission(makePlan({ attemptId: 'h-json' }), {
        policy: makePolicy({ adapter: { kind: 'helper', executable: malformedHelper } }),
        cache: new StorageAdmissionAttemptCache(),
        logger
      })
    ).toMatchObject({ status: 'denied', code: 'malformed_response', terminal: true })

    const adapter = createHelperStorageAdmissionAdapter({
      kind: 'helper',
      executable: refuseHelper
    })
    expect(await adapter.evaluate(makePlan(), new AbortController().signal, 1_000)).toMatchObject({
      status: 'denied',
      code: 'refused',
      safeReason: 'helper_refused_exit_75',
      terminal: true
    })
  })

  it('proves OS process-group retirement of parent and descendant on helper timeout', async () => {
    const pidDir = mkdtempSync(join(tmpdir(), 'orca-storage-pids-timeout-'))
    tempDirs.push(pidDir)
    const timeoutPidFile = join(pidDir, 'timeout.json')
    const timeoutPidTmpFile = join(pidDir, 'timeout.json.tmp')
    const helper = createHelperStub(`
      import { spawn } from 'node:child_process'
      import { renameSync, writeFileSync } from 'node:fs'
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(timeoutPidTmpFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }))
      renameSync(${JSON.stringify(timeoutPidTmpFile)}, ${JSON.stringify(timeoutPidFile)})
      setInterval(() => {}, 1000)
    `)

    const pidPromise = waitForFileContent(timeoutPidFile, 3_000)
    const evalPromise = evaluateStorageAdmission(makePlan({ attemptId: 'h-hung-timeout' }), {
      policy: makePolicy({
        deadlineMs: 1_500,
        adapter: { kind: 'helper', executable: helper }
      }),
      deadlineMs: 1_500,
      cache: new StorageAdmissionAttemptCache(),
      logger: () => {}
    })
    const [pidContent, timeoutResult] = await Promise.all([pidPromise, evalPromise])
    expect(timeoutResult).toMatchObject({
      status: 'denied',
      code: 'deadline_exceeded',
      terminal: true
    })
    const timeoutPids: { parentPid: number; childPid: number } = JSON.parse(pidContent)
    spawnedPids.push(timeoutPids.parentPid, timeoutPids.childPid)
    expect(isPidAlive(timeoutPids.parentPid)).toBe(false)
    expect(isPidAlive(timeoutPids.childPid)).toBe(false)
    if (timeoutResult.status === 'denied') {
      expect(isStorageAdmissionDenialError(new StorageAdmissionError(timeoutResult))).toBe(true)
    }
  })

  it('proves OS process-group retirement of parent and descendant on helper abort', async () => {
    const pidDir = mkdtempSync(join(tmpdir(), 'orca-storage-pids-abort-'))
    tempDirs.push(pidDir)
    const abortPidFile = join(pidDir, 'abort.json')
    const helper = createHelperStub(`
      import { spawn } from 'node:child_process'
      import { writeFileSync } from 'node:fs'
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(abortPidFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }))
      setInterval(() => {}, 1000)
    `)

    const abortController = new AbortController()
    const abortPromise = evaluateStorageAdmission(makePlan({ attemptId: 'h-hung-abort' }), {
      policy: makePolicy({
        deadlineMs: 2_000,
        adapter: { kind: 'helper', executable: helper }
      }),
      signal: abortController.signal,
      deadlineMs: 2_000,
      cache: new StorageAdmissionAttemptCache(),
      logger: () => {}
    })
    const abortPids: { parentPid: number; childPid: number } = JSON.parse(
      await waitForFileContent(abortPidFile)
    )
    spawnedPids.push(abortPids.parentPid, abortPids.childPid)
    abortController.abort()
    const abortResult = await abortPromise
    expect(abortResult).toMatchObject({ status: 'denied', code: 'canceled', terminal: true })
    expect(isPidAlive(abortPids.parentPid)).toBe(false)
    expect(isPidAlive(abortPids.childPid)).toBe(false)
  })
})
