import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  StorageAdmissionAttemptCache,
  StorageAdmissionError,
  applyStorageAdmissionToSpec,
  currentExecutionIdentity,
  evaluateStorageAdmission,
  type StorageAdmissionCanonicalRoots,
  type StorageAdmissionHostPolicy,
  type StorageAdmissionPlan
} from './index'
import { spawnProviderProcess } from '../provider-process/provider-process-spawn'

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

function makePlan(cwd: string, agent = 'claude', attemptId = 'iso-1'): StorageAdmissionPlan {
  return {
    attemptId,
    targetHost: 'local',
    executionIdentity: currentExecutionIdentity('local'),
    launchClass: 'managed-workspace',
    route: 'provider-direct',
    agent,
    cwd,
    outputDestinations: { workspace: cwd }
  }
}

describe.skipIf(process.platform === 'win32')('isolated storage admission bridge E2E', () => {
  const tempDirs: string[] = []
  const spawnedPids: number[] = []

  afterEach(() => {
    for (const pid of spawnedPids.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
    for (const dir of tempDirs.splice(0)) {
      try {
        chmodSync(dir, 0o755)
      } catch {}
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupIsolatedBridgeFixture() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-storage-isolated-e2e-')))
    tempDirs.push(root)
    const allowedRoot = join(root, 'allowed')
    const deniedInternalDir = join(root, 'internal')
    const canonicalRoots: StorageAdmissionCanonicalRoots = {
      workspace: join(allowedRoot, 'workspace'),
      build: join(allowedRoot, 'build'),
      cache: join(allowedRoot, 'cache'),
      scratch: join(allowedRoot, 'scratch'),
      render: join(allowedRoot, 'render'),
      vm: join(allowedRoot, 'vm')
    }
    mkdirSync(deniedInternalDir, { recursive: true })
    for (const dir of Object.values(canonicalRoots)) {
      mkdirSync(dir, { recursive: true })
    }
    const checkerPath = join(root, 'checker.mjs')
    const bridgePath = join(root, 'bridge.mjs')
    const checkerPolicyPath = join(root, 'checker-policy.json')
    writeFileSync(
      checkerPolicyPath,
      JSON.stringify({
        allowedRoot,
        deniedPrefix: deniedInternalDir,
        roots: canonicalRoots
      }),
      'utf8'
    )
    // Positional CLI checker matching: <node> <checker> <policy> <workspace> <agent-id>
    writeFileSync(
      checkerPath,
      `import { accessSync, constants, statSync } from 'node:fs'
import { readFileSync } from 'node:fs'
const [, , policyFile, workspace, agentId] = process.argv
if (!policyFile || !workspace || !agentId) process.exit(64)
const cfg = JSON.parse(readFileSync(policyFile, 'utf8'))
if (workspace.startsWith(cfg.deniedPrefix)) {
  process.stderr.write('denied_internal_workspace\\n')
  process.exit(75)
}
for (const rootDir of Object.values(cfg.roots)) {
  try {
    if (!statSync(rootDir).isDirectory()) process.exit(75)
    accessSync(rootDir, constants.W_OK)
  } catch {
    process.stderr.write('unwritable_or_missing_root\\n')
    process.exit(75)
  }
}
process.stdout.write(JSON.stringify(cfg.roots))
`,
      'utf8'
    )
    // Operator bridge translating JSON stdin plan into positional CLI args without shell interpolation.
    writeFileSync(
      bridgePath,
      `#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const [checker, policyFile] = process.argv.slice(2)
const plan = JSON.parse(readFileSync(0, 'utf8'))
const res = spawnSync(process.execPath, [checker, policyFile, plan.cwd, plan.agent], {
  stdio: ['ignore', 'pipe', 'pipe']
})
if (res.stdout?.length) process.stdout.write(res.stdout)
if (res.stderr?.length) process.stderr.write(res.stderr)
process.exit(res.status ?? 1)
`,
      'utf8'
    )
    chmodSync(bridgePath, 0o755)
    const policy: StorageAdmissionHostPolicy = {
      schemaVersion: 1,
      enabled: true,
      deadlineMs: 2_000,
      allowControlRecoveryBypass: true,
      adapter: {
        kind: 'helper',
        executable: bridgePath,
        args: [checkerPath, checkerPolicyPath]
      }
    }
    return {
      root,
      allowedRoot,
      deniedInternalDir,
      canonicalRoots,
      checkerPath,
      checkerPolicyPath,
      policy
    }
  }

  it('admits allowed writable temp root, applies canonical cwd and env, and writes inside allowed root only', async () => {
    const fx = setupIsolatedBridgeFixture()
    const decision = await evaluateStorageAdmission(
      makePlan(fx.canonicalRoots.workspace, 'claude', 'iso-allow'),
      { policy: fx.policy, cache: new StorageAdmissionAttemptCache(), logger: () => {} }
    )
    expect(decision.status).toBe('admitted')
    if (decision.status !== 'admitted') {
      throw new Error('Expected admitted decision')
    }
    const initialEnv: Record<string, string | undefined> = {
      TMPDIR: fx.deniedInternalDir,
      CARGO_TARGET_DIR: fx.deniedInternalDir
    }
    const spec = applyStorageAdmissionToSpec(
      {
        program: '/opt/orca/orca-provider-exec',
        cwd: fx.canonicalRoots.workspace,
        env: initialEnv
      },
      decision
    )
    expect(basename(spec.program)).toBe('orca-provider-exec')
    expect(spec.cwd).toBe(fx.canonicalRoots.workspace)
    expect(spec.env.TMPDIR).toBe(fx.canonicalRoots.scratch)
    expect(spec.env.CARGO_TARGET_DIR).toBe(fx.canonicalRoots.build)
    expect(spec.env.XDG_CACHE_HOME).toBe(fx.canonicalRoots.cache)

    const exitCode = await new Promise<number | null>((resolve) => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          `import('node:fs').then(fs => {
            fs.writeFileSync(process.env.TMPDIR + '/scratch-ok.txt', process.cwd());
            fs.writeFileSync(process.env.CARGO_TARGET_DIR + '/build-ok.txt', 'ok');
          })`
        ],
        { cwd: spec.cwd, env: { PATH: process.env.PATH, ...spec.env }, stdio: 'ignore' }
      )
      child.once('close', resolve)
    })
    expect(exitCode).toBe(0)
    expect(readFileSync(join(fx.canonicalRoots.scratch, 'scratch-ok.txt'), 'utf8')).toBe(
      fx.canonicalRoots.workspace
    )
    expect(existsSync(join(fx.canonicalRoots.build, 'build-ok.txt'))).toBe(true)
    expect(existsSync(join(fx.deniedInternalDir, 'scratch-ok.txt'))).toBe(false)
    expect(existsSync(join(fx.deniedInternalDir, 'build-ok.txt'))).toBe(false)
  })

  it('terminally denies internal paths and preserves orca-provider-exec without spawning or writing', async () => {
    const fx = setupIsolatedBridgeFixture()
    const capturedSpecs: ProcessSpec[] = []
    const spawnImpl = vi.fn((spec: ProcessSpec) => {
      capturedSpecs.push(spec)
      throw new Error('stop-after-capture')
    })

    const deniedChild = spawnProviderProcess(
      {
        program: '/opt/orca/orca-provider-exec',
        args: [
          '--cli-input-fd7',
          '1000',
          '3000',
          'session',
          'stdin-end-and-sigterm',
          '--',
          'claude'
        ],
        command: 'claude',
        cwd: fx.deniedInternalDir,
        env: {},
        detached: true,
        supervised: true,
        scriptOwner: false,
        lifetime: 'session',
        closeRequest: 'stdin-end-and-sigterm',
        stdinEndGraceMs: 1_000,
        sigtermGraceMs: 3_000
      },
      spawnImpl,
      false,
      undefined,
      {
        attemptId: 'iso-deny',
        evaluateOptions: {
          policy: fx.policy,
          cache: new StorageAdmissionAttemptCache(),
          logger: () => {}
        }
      }
    )
    const deniedErr = await new Promise<Error>((resolve) => deniedChild.once('error', resolve))
    expect(deniedErr).toBeInstanceOf(StorageAdmissionError)
    expect(spawnImpl).not.toHaveBeenCalled()
    expect(existsSync(join(fx.deniedInternalDir, 'scratch-ok.txt'))).toBe(false)

    const admittedChild = spawnProviderProcess(
      {
        program: '/opt/orca/orca-provider-exec',
        args: [
          '--cli-input-fd7',
          '1000',
          '3000',
          'session',
          'stdin-end-and-sigterm',
          '--',
          'claude'
        ],
        command: 'claude',
        cwd: fx.canonicalRoots.workspace,
        env: {},
        detached: true,
        supervised: true,
        scriptOwner: false,
        lifetime: 'session',
        closeRequest: 'stdin-end-and-sigterm',
        stdinEndGraceMs: 1_000,
        sigtermGraceMs: 3_000
      },
      spawnImpl,
      false,
      undefined,
      {
        attemptId: 'iso-exec-name',
        evaluateOptions: {
          policy: fx.policy,
          cache: new StorageAdmissionAttemptCache(),
          logger: () => {}
        }
      }
    )
    await new Promise<Error>((resolve) => admittedChild.once('error', resolve))
    expect(spawnImpl).toHaveBeenCalledTimes(1)
    expect(capturedSpecs[0]?.program).toBe('/opt/orca/orca-provider-exec')
    expect(basename(capturedSpecs[0]?.program ?? '')).toBe('orca-provider-exec')
  })

  it('terminally denies missing or unwritable roots with zero files written', async () => {
    const fx = setupIsolatedBridgeFixture()
    rmSync(fx.canonicalRoots.scratch, { recursive: true, force: true })
    const missingRes = await evaluateStorageAdmission(
      makePlan(fx.canonicalRoots.workspace, 'claude', 'iso-missing'),
      { policy: fx.policy, cache: new StorageAdmissionAttemptCache(), logger: () => {} }
    )
    expect(missingRes).toMatchObject({ status: 'denied', code: 'refused', terminal: true })

    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      mkdirSync(fx.canonicalRoots.scratch, { recursive: true })
      chmodSync(fx.canonicalRoots.scratch, 0o555)
      try {
        const unwritableRes = await evaluateStorageAdmission(
          makePlan(fx.canonicalRoots.workspace, 'claude', 'iso-ro'),
          { policy: fx.policy, cache: new StorageAdmissionAttemptCache(), logger: () => {} }
        )
        expect(unwritableRes).toMatchObject({ status: 'denied', code: 'refused', terminal: true })
      } finally {
        chmodSync(fx.canonicalRoots.scratch, 0o755)
      }
    }
    expect(existsSync(join(fx.deniedInternalDir, 'scratch-ok.txt'))).toBe(false)
  })

  it('retires hung positional bridge helper and its descendant on deadline timeout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-storage-bridge-hang-'))
    tempDirs.push(root)
    const pidFile = join(root, 'pids.json')
    const pidTmpFile = join(root, 'pids.json.tmp')
    const hungBridge = join(root, 'hung-bridge.mjs')
    writeFileSync(
      hungBridge,
      `#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
writeFileSync(${JSON.stringify(pidTmpFile)}, JSON.stringify({ parentPid: process.pid, childPid: child.pid }))
renameSync(${JSON.stringify(pidTmpFile)}, ${JSON.stringify(pidFile)})
setInterval(() => {}, 1000)
`,
      'utf8'
    )
    chmodSync(hungBridge, 0o755)
    const pidPromise = waitForFileContent(pidFile, 3_000)
    const evalPromise = evaluateStorageAdmission(makePlan(root, 'claude', 'iso-hang'), {
      policy: {
        schemaVersion: 1,
        enabled: true,
        deadlineMs: 1_500,
        allowControlRecoveryBypass: true,
        adapter: { kind: 'helper', executable: hungBridge, args: ['policy', root] }
      },
      deadlineMs: 1_500,
      cache: new StorageAdmissionAttemptCache(),
      logger: () => {}
    })
    const [pidContent, result] = await Promise.all([pidPromise, evalPromise])
    expect(result).toMatchObject({ status: 'denied', code: 'deadline_exceeded', terminal: true })
    const pids: { parentPid: number; childPid: number } = JSON.parse(pidContent)
    spawnedPids.push(pids.parentPid, pids.childPid)
    expect(isPidAlive(pids.parentPid)).toBe(false)
    expect(isPidAlive(pids.childPid)).toBe(false)
  })
})
