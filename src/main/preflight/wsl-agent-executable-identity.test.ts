import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { runPreflightScriptInWsl } from './preflight-wsl-command'
import {
  parseWslExecutablePathRecord,
  type WslExecutablePathRecord
} from './agent-launch-wsl-paths'
import {
  _resetWslAgentExecutableIdentityCache,
  buildWslStaticIdentityScript,
  invalidateWslAgentExecutableIdentityCache,
  probeWslAgentExecutableIdentity
} from './wsl-agent-executable-identity'
import {
  buildWslExecutableVerificationScript,
  WSL_EXECUTABLE_MISSING_EXIT_STATUS,
  WSL_MISSING_BEGIN,
  WSL_MISSING_END
} from './wsl-agent-executable-identity-script'

vi.mock('./preflight-wsl-command', () => ({
  runPreflightScriptInWsl: vi.fn()
}))

type WslProcessResult = Awaited<ReturnType<typeof runPreflightScriptInWsl>>

const STEP_CODE_MARKERS = [
  '# step - AI coding assistant with read, bash, edit, write tools',
  '# ~/.stepcode/config.toml Settings: models, compaction, permissions'
]

const SMALLSTEP_MARKERS = ['# NAME', '# step -- plumbing for distributed systems', '# USAGE']

const tempDirs: string[] = []

function wslResult(code: number, overrides: Partial<WslProcessResult> = {}): WslProcessResult {
  return {
    environmentResolved: true,
    code,
    stdout: '',
    stderr: '',
    timedOut: false,
    outputTruncated: false,
    ...overrides
  }
}

async function createTempDir(prefix = 'orca-wsl-step-'): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

async function writeFakeExecutable(
  dir: string,
  name: string,
  markers: readonly string[],
  logPath?: string
): Promise<string> {
  await mkdir(dir, { recursive: true })
  const filePath = path.join(dir, name)
  const body = [
    '#!/bin/sh',
    ...(logPath ? [`printf 'run\\n' >> '${logPath.replace(/'/g, "'\\''")}'`] : []),
    `: <<'__ORCA_TEST_MARKERS__'`,
    ...markers,
    '__ORCA_TEST_MARKERS__'
  ].join('\n')
  await writeFile(filePath, `${body}\n`, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

async function readRunCount(logPath: string): Promise<number> {
  const raw = await readFile(logPath, 'utf8').catch(() => '')
  return raw.split(/\r?\n/).filter(Boolean).length
}

async function executeGuestScript(
  script: string,
  args: { cwd: string; home: string; pathEnv: string }
): Promise<Awaited<ReturnType<typeof runProcess>>> {
  const result = await runProcess({
    program: '/bin/sh',
    args: ['-c', script],
    cwd: args.cwd,
    env: {
      PATH: args.pathEnv,
      HOME: args.home,
      LANG: 'C'
    },
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024
  })
  expect(result.timedOut).toBe(false)
  return result
}

function parseRecords(stdout: string): WslExecutablePathRecord | null {
  return parseWslExecutablePathRecord(stdout, { inner: false, script: false })
}

afterEach(async () => {
  _resetWslAgentExecutableIdentityCache()
  vi.mocked(runPreflightScriptInWsl).mockReset()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('WSL Step Code static executable check', () => {
  it('verifies valid Step Code and rejects Smallstep with a minimal candidate-only PATH', async () => {
    const root = await createTempDir()
    const stepDir = path.join(root, 'step-only')
    const smallstepDir = path.join(root, 'smallstep-only')
    const stepLog = path.join(root, 'step.log')
    const smallstepLog = path.join(root, 'smallstep.log')
    await writeFakeExecutable(stepDir, 'step', STEP_CODE_MARKERS, stepLog)
    await writeFakeExecutable(smallstepDir, 'step', SMALLSTEP_MARKERS, smallstepLog)

    const script = buildWslStaticIdentityScript('step', 'step', [])
    const valid = await executeGuestScript(script, {
      cwd: root,
      home: root,
      pathEnv: stepDir
    })
    expect(valid.code).toBe(0)
    expect(valid.stdout).toBe('')

    const smallstep = await executeGuestScript(script, {
      cwd: root,
      home: root,
      pathEnv: smallstepDir
    })
    expect(smallstep.code).not.toBe(0)

    await expect(readRunCount(stepLog)).resolves.toBe(0)
    await expect(readRunCount(smallstepLog)).resolves.toBe(0)
  })

  it('honors a PATH override and resolves paths with spaces into absolute records', async () => {
    const root = await createTempDir()
    const shadowDir = path.join(root, 'shadow')
    const stepDir = path.join(root, 'Step Code dir')
    await writeFakeExecutable(shadowDir, 'step', SMALLSTEP_MARKERS)
    await writeFakeExecutable(stepDir, 'step', STEP_CODE_MARKERS)

    const overrideScript = buildWslStaticIdentityScript('step', 'step', [], {
      PATH: stepDir
    })
    const overrideResult = await executeGuestScript(overrideScript, {
      cwd: root,
      home: root,
      pathEnv: shadowDir
    })
    expect(overrideResult.code).toBe(0)

    const script = buildWslExecutableVerificationScript(
      {
        kind: 'direct',
        agent: 'step',
        outer: { text: 'step', expandHome: false },
        outerEnv: { PATH: stepDir }
      },
      { emitPaths: true }
    )
    const result = await executeGuestScript(script, { cwd: root, home: root, pathEnv: shadowDir })
    expect(result.code).toBe(0)
    expect(parseRecords(result.stdout)).toEqual({ outer: path.join(stepDir, 'step') })
  })

  it('expands tilde only when the launch shell would expand it', async () => {
    const root = await createTempDir()
    const home = path.join(root, 'home dir')
    await writeFakeExecutable(path.join(home, 'bin'), 'step', STEP_CODE_MARKERS)
    const emptyPath = path.join(root, 'empty-path')

    const expanded = buildWslStaticIdentityScript('step', '~/bin/step', [], undefined, {
      command: true
    })
    const expandedResult = await executeGuestScript(expanded, {
      cwd: root,
      home,
      pathEnv: emptyPath
    })
    expect(expandedResult.code).toBe(0)

    const literal = buildWslStaticIdentityScript('step', '~/bin/step', [], undefined, {
      command: false
    })
    const literalResult = await executeGuestScript(literal, {
      cwd: root,
      home,
      pathEnv: emptyPath
    })
    expect(literalResult.code).not.toBe(0)
  })

  it('resolves env wrappers and runtime script wrappers with env-file checks without executing them', async () => {
    const root = await createTempDir()
    const shadowDir = path.join(root, 'shadow')
    const scopedDir = path.join(root, 'scoped dir')
    const wrapperDir = path.join(root, 'wrapper dir')
    const nodeDir = path.join(root, 'node-bin')
    const envBinDir = path.join(root, 'env-bin')
    const stepLog = path.join(root, 'step.log')
    const nodeLog = path.join(root, 'node.log')
    await writeFakeExecutable(shadowDir, 'step', SMALLSTEP_MARKERS)
    await writeFakeExecutable(scopedDir, 'step', STEP_CODE_MARKERS, stepLog)
    await writeFakeExecutable(nodeDir, 'node', SMALLSTEP_MARKERS, nodeLog)
    await writeFakeExecutable(envBinDir, 'env', SMALLSTEP_MARKERS)
    await mkdir(wrapperDir, { recursive: true })
    const wrapperScript = path.join(wrapperDir, 'step-wrapper.mjs')
    const wrapperLog = path.join(root, 'wrapper.log')
    await writeFile(
      wrapperScript,
      [
        '#!/bin/sh',
        `printf 'run\\n' >> '${wrapperLog.replace(/'/g, "'\\''")}'`,
        `: <<'__ORCA_TEST_MARKERS__'`,
        ...STEP_CODE_MARKERS,
        '__ORCA_TEST_MARKERS__'
      ].join('\n'),
      'utf8'
    )
    await chmod(wrapperScript, 0o755)

    const envWrapper = buildWslStaticIdentityScript('step', 'env', [
      'API_KEY=ignore-this-secret',
      `PATH=${scopedDir}`,
      'step'
    ])
    expect(envWrapper).not.toContain('ignore-this-secret')
    const envResult = await executeGuestScript(envWrapper, {
      cwd: root,
      home: root,
      pathEnv: [envBinDir, shadowDir].join(path.delimiter)
    })
    expect(envResult.code).toBe(0)

    const runtimeRequest = {
      kind: 'runtime' as const,
      agent: 'step' as const,
      outer: { text: 'node', expandHome: false },
      outerEnv: { PATH: nodeDir },
      script: {
        script: { text: './step-wrapper.mjs', expandHome: false },
        runtimeArgs: [
          { text: '--env-file', expandHome: false },
          { text: './step.env', expandHome: false }
        ]
      }
    }
    const script = buildWslExecutableVerificationScript(runtimeRequest, { emitPaths: true })
    const missingEnvFile = await executeGuestScript(script, {
      cwd: wrapperDir,
      home: root,
      pathEnv: nodeDir
    })
    expect(missingEnvFile.code).not.toBe(0)

    await writeFile(path.join(wrapperDir, 'step.env'), '', 'utf8')
    const verified = await executeGuestScript(script, {
      cwd: wrapperDir,
      home: root,
      pathEnv: nodeDir
    })
    expect(verified.code).toBe(0)
    expect(parseWslExecutablePathRecord(verified.stdout, { inner: false, script: true })).toEqual({
      outer: path.join(nodeDir, 'node'),
      script: wrapperScript
    })

    await writeFile(wrapperScript, SMALLSTEP_MARKERS.join('\n'), 'utf8')
    const rejected = await executeGuestScript(script, {
      cwd: wrapperDir,
      home: root,
      pathEnv: nodeDir
    })
    expect(rejected.code).not.toBe(0)

    await expect(readRunCount(stepLog)).resolves.toBe(0)
    await expect(readRunCount(nodeLog)).resolves.toBe(0)
    await expect(readRunCount(wrapperLog)).resolves.toBe(0)
  })

  it.skipIf(process.platform === 'win32')(
    'resolves runtime script traversal lexically for node and physically for bun',
    async () => {
      const root = await createTempDir()
      const binDir = path.join(root, 'bin')
      const nodePath = await writeFakeExecutable(binDir, 'node', SMALLSTEP_MARKERS)
      const bunPath = await writeFakeExecutable(binDir, 'bun', SMALLSTEP_MARKERS)
      const front = path.join(root, 'front')
      const realChild = path.join(root, 'real', 'child')
      await mkdir(front)
      await mkdir(realChild, { recursive: true })
      await symlink(realChild, path.join(front, 'current'), 'dir')
      const nodeScript = path.join(front, 'step.mjs')
      const bunScript = path.join(root, 'real', 'step.mjs')
      await writeFile(nodeScript, STEP_CODE_MARKERS.join('\n'), 'utf8')
      await writeFile(bunScript, SMALLSTEP_MARKERS.join('\n'), 'utf8')
      const request = (runtime: 'node' | 'bun') => ({
        kind: 'runtime' as const,
        agent: 'step' as const,
        outer: { text: runtime, expandHome: false },
        outerEnv: { PATH: binDir },
        script: {
          script: { text: 'front/current/../step.mjs', expandHome: false },
          runtimeArgs: []
        }
      })

      const nodeResult = await executeGuestScript(
        buildWslExecutableVerificationScript(request('node'), { emitPaths: true }),
        { cwd: root, home: root, pathEnv: '' }
      )
      expect(nodeResult.code).toBe(0)
      expect(
        parseWslExecutablePathRecord(nodeResult.stdout, { inner: false, script: true })
      ).toEqual({ outer: nodePath, script: nodeScript })

      const fromHome = request('node')
      fromHome.script.script = { text: '~/../step.mjs', expandHome: true }
      const homeResult = await executeGuestScript(
        buildWslExecutableVerificationScript(fromHome, { emitPaths: true }),
        { cwd: root, home: path.join(front, 'current'), pathEnv: '' }
      )
      expect(homeResult.code).toBe(0)
      expect(
        parseWslExecutablePathRecord(homeResult.stdout, { inner: false, script: true })
      ).toEqual({ outer: nodePath, script: nodeScript })

      const bunRejected = await executeGuestScript(
        buildWslExecutableVerificationScript(request('bun'), { emitPaths: true }),
        { cwd: root, home: root, pathEnv: '' }
      )
      expect(bunRejected.code).not.toBe(0)

      await writeFile(nodeScript, SMALLSTEP_MARKERS.join('\n'), 'utf8')
      await writeFile(bunScript, STEP_CODE_MARKERS.join('\n'), 'utf8')
      const bunResult = await executeGuestScript(
        buildWslExecutableVerificationScript(request('bun'), { emitPaths: true }),
        { cwd: root, home: root, pathEnv: '' }
      )
      expect(bunResult.code).toBe(0)
      expect(
        parseWslExecutablePathRecord(bunResult.stdout, { inner: false, script: true })
      ).toEqual({ outer: bunPath, script: bunScript })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'lexically normalizes absolute node script paths before the missing-role check',
    async () => {
      const root = await createTempDir()
      const binDir = path.join(root, 'bin')
      await writeFakeExecutable(binDir, 'node', SMALLSTEP_MARKERS)
      const front = path.join(root, 'front')
      const realChild = path.join(root, 'real', 'child')
      await mkdir(front)
      await mkdir(realChild, { recursive: true })
      await symlink(realChild, path.join(front, 'current'), 'dir')
      await writeFile(path.join(root, 'real', 'step.mjs'), STEP_CODE_MARKERS.join('\n'), 'utf8')

      const script = buildWslExecutableVerificationScript(
        {
          kind: 'runtime',
          agent: 'step',
          outer: { text: 'node', expandHome: false },
          outerEnv: { PATH: binDir },
          script: {
            script: { text: `${root}/front/current/../step.mjs`, expandHome: false },
            runtimeArgs: []
          }
        },
        { emitPaths: true, reportMissing: true }
      )
      const result = await executeGuestScript(script, { cwd: root, home: root, pathEnv: '' })
      expect(result.code).toBe(WSL_EXECUTABLE_MISSING_EXIT_STATUS)
      expect(result.stdout.split('\0')).toEqual([WSL_MISSING_BEGIN, '', '', '1', WSL_MISSING_END])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'expands env-wrapped tilde scripts from the calling shell HOME before env overrides',
    async () => {
      const root = await createTempDir()
      const shellHome = path.join(root, 'home dir')
      const envDir = path.join(root, 'env-bin')
      const nodeDir = path.join(root, 'node-bin')
      await writeFakeExecutable(envDir, 'env', SMALLSTEP_MARKERS)
      await writeFakeExecutable(nodeDir, 'node', SMALLSTEP_MARKERS)
      await mkdir(shellHome)
      await writeFile(path.join(shellHome, 'step.mjs'), STEP_CODE_MARKERS.join('\n'), 'utf8')
      const pathEnv = [envDir, nodeDir].join(path.delimiter)

      const expanded = buildWslStaticIdentityScript(
        'step',
        'env',
        ['HOME=/tmp/new', 'node', '~/step.mjs'],
        undefined,
        { args: [false, false, true] }
      )
      const expandedResult = await executeGuestScript(expanded, {
        cwd: root,
        home: shellHome,
        pathEnv
      })
      expect(expandedResult.code).toBe(0)

      const literal = buildWslStaticIdentityScript(
        'step',
        'env',
        ['HOME=/tmp/new', 'node', '~/step.mjs'],
        undefined,
        { args: [false, false, false] }
      )
      const literalResult = await executeGuestScript(literal, {
        cwd: root,
        home: shellHome,
        pathEnv
      })
      expect(literalResult.code).not.toBe(0)
    }
  )

  it('resolves symlinked direct, env, and runtime roles to physical paths without running candidates', async () => {
    const root = await createTempDir()
    const versionA = path.join(root, 'version-a')
    const stepPath = await writeFakeExecutable(
      path.join(versionA, 'bin'),
      'step',
      STEP_CODE_MARKERS
    )
    const current = path.join(root, 'current')
    await symlink(versionA, current)

    const directScript = buildWslExecutableVerificationScript(
      {
        kind: 'direct',
        agent: 'step',
        outer: { text: 'step', expandHome: false },
        outerEnv: { PATH: path.join(current, 'bin') }
      },
      { emitPaths: true }
    )
    const directResult = await executeGuestScript(directScript, {
      cwd: root,
      home: root,
      pathEnv: ''
    })
    expect(directResult.code).toBe(0)
    expect(parseRecords(directResult.stdout)).toEqual({ outer: await realpath(stepPath) })

    const envVersion = path.join(root, 'env-version-a')
    const envPath = await writeFakeExecutable(envVersion, 'env', SMALLSTEP_MARKERS)
    const envCurrent = path.join(root, 'env-current')
    await symlink(envVersion, envCurrent)
    const envScript = buildWslExecutableVerificationScript(
      {
        kind: 'env',
        agent: 'step',
        outer: { text: 'env', expandHome: false },
        outerEnv: { PATH: envCurrent },
        inner: { text: 'step', expandHome: false },
        innerEnv: { PATH: path.join(current, 'bin') }
      },
      { emitPaths: true }
    )
    const envResult = await executeGuestScript(envScript, {
      cwd: root,
      home: root,
      pathEnv: ''
    })
    expect(envResult.code).toBe(0)
    expect(parseWslExecutablePathRecord(envResult.stdout, { inner: true, script: false })).toEqual({
      outer: await realpath(envPath),
      inner: await realpath(stepPath)
    })

    const nodeVersion = path.join(root, 'node-version-a')
    const nodePath = await writeFakeExecutable(nodeVersion, 'node', SMALLSTEP_MARKERS)
    const nodeCurrent = path.join(root, 'node-current')
    await symlink(nodeVersion, nodeCurrent)
    const scriptVersion = path.join(root, 'script-version-a')
    await mkdir(scriptVersion, { recursive: true })
    const scriptPath = path.join(scriptVersion, 'step-wrapper.mjs')
    await writeFile(scriptPath, STEP_CODE_MARKERS.join('\n'), 'utf8')
    const scriptCurrent = path.join(root, 'script-current')
    await symlink(scriptVersion, scriptCurrent)
    const runtimeScript = buildWslExecutableVerificationScript(
      {
        kind: 'runtime',
        agent: 'step',
        outer: { text: 'node', expandHome: false },
        outerEnv: { PATH: nodeCurrent },
        script: {
          script: { text: path.join(scriptCurrent, 'step-wrapper.mjs'), expandHome: false },
          runtimeArgs: []
        }
      },
      { emitPaths: true }
    )
    const runtimeResult = await executeGuestScript(runtimeScript, {
      cwd: root,
      home: root,
      pathEnv: ''
    })
    expect(runtimeResult.code).toBe(0)
    expect(
      parseWslExecutablePathRecord(runtimeResult.stdout, { inner: false, script: true })
    ).toEqual({
      outer: await realpath(nodePath),
      script: await realpath(scriptPath)
    })
  })

  it('rejects line-breaking physical paths instead of stripping trailing newlines', async () => {
    const root = await createTempDir()
    const binDir = path.join(root, 'bin')
    await mkdir(binDir, { recursive: true })
    const targetPath = await writeFakeExecutable(binDir, 'step\n', STEP_CODE_MARKERS)
    await symlink(path.basename(targetPath), path.join(binDir, 'step'))

    const script = buildWslExecutableVerificationScript(
      {
        kind: 'direct',
        agent: 'step',
        outer: { text: 'step', expandHome: false },
        outerEnv: { PATH: binDir }
      },
      { emitPaths: true }
    )
    const result = await executeGuestScript(script, { cwd: root, home: root, pathEnv: '' })
    expect(result.code).not.toBe(0)
    expect(parseRecords(result.stdout)).toBeNull()
  })
})

describe('WSL Step Code identity probe cache', () => {
  it('does not join or cache stale in-flight verdicts after refresh invalidation', async () => {
    const first = Promise.withResolvers<WslProcessResult>()
    vi.mocked(runPreflightScriptInWsl)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(wslResult(0))

    const staleProbe = probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])

    // User installs Step Code and clicks refresh while the first Smallstep scan is still running.
    invalidateWslAgentExecutableIdentityCache('Ubuntu')
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(true)

    // The superseded Smallstep scan finishes later and must not overwrite the verified verdict.
    first.resolve(wslResult(1))
    await expect(staleProbe).resolves.toBe(false)
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it('does not negatively cache unresolved WSL environment failures and recovers immediately', async () => {
    vi.mocked(runPreflightScriptInWsl)
      .mockResolvedValueOnce(wslResult(127, { environmentResolved: false }))
      .mockResolvedValueOnce(wslResult(0, { environmentResolved: true }))

    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(false)

    // Once the WSL environment recovers, the very next probe re-runs and detects Step Code immediately.
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it('caches definitive failures when environmentResolved is true and caches positive proofs even when unresolved', async () => {
    vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(
      wslResult(1, { environmentResolved: true })
    )

    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(false)
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(false)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(1)

    // Positive proof with environmentResolved: false is still cacheable.
    vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(
      wslResult(0, { environmentResolved: false })
    )
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, 'step', [])
    ).resolves.toBe(true)
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, 'step', [])
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it('rejects truncated verification output without caching the failure', async () => {
    vi.mocked(runPreflightScriptInWsl)
      .mockResolvedValueOnce(wslResult(0, { outputTruncated: true }))
      .mockResolvedValueOnce(wslResult(0))

    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(false)
    await expect(
      probeWslAgentExecutableIdentity('step', { distro: 'Ubuntu' }, 'step', [])
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform === 'win32')(
    'keys the cache on effective HOME/PATH and target wrapper while ignoring unrelated env',
    async () => {
      const root = await createTempDir()
      const homeStep = path.join(root, 'test path')
      const homeAlt = path.join(root, 'alt')
      await writeFakeExecutable(homeStep, 'step', STEP_CODE_MARKERS)
      await writeFakeExecutable(homeAlt, 'step', SMALLSTEP_MARKERS)
      vi.mocked(runPreflightScriptInWsl).mockImplementation(
        async (_target, script, timeoutMs, options = {}) => {
          const result = await runProcess({
            program: '/bin/sh',
            args: ['-c', script],
            ...(options.cwd ? { cwd: options.cwd } : {}),
            env: { PATH: '', HOME: homeStep, LANG: 'C' },
            timeoutMs,
            maxOutputBytes: options.maxOutputBytes ?? 64 * 1024
          })
          return wslResult(result.code ?? 1, {
            stdout: result.stdout,
            stderr: result.stderr,
            timedOut: result.timedOut,
            outputTruncated: result.outputTruncated ?? false
          })
        }
      )

      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, '~/step', [], {
          HOME: homeStep
        })
      ).resolves.toBe(true)
      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, '~/step', [], {
          HOME: homeAlt
        })
      ).resolves.toBe(true)
      expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)

      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, '~/step', [], {
          HOME: homeStep,
          API_KEY: 'unrelated-secret'
        })
      ).resolves.toBe(true)
      expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)

      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, '~/step', [], {
          HOME: homeStep,
          PATH: root
        })
      ).resolves.toBe(true)
      expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(3)

      vi.mocked(runPreflightScriptInWsl).mockResolvedValue(wslResult(0))
      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, 'env', [
          'API_KEY=secret-one',
          'step'
        ])
      ).resolves.toBe(true)
      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, 'env', [
          'API_KEY=secret-two',
          'step'
        ])
      ).resolves.toBe(true)
      expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(4)
      await expect(
        probeWslAgentExecutableIdentity('step', { distro: 'Debian' }, 'env', [
          'API_KEY=secret-one',
          'other-step'
        ])
      ).resolves.toBe(true)
      expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(5)
      const scripts = vi
        .mocked(runPreflightScriptInWsl)
        .mock.calls.slice(3)
        .map((call) => call[1])
      expect(scripts.some((script) => script.includes('secret'))).toBe(false)
    }
  )
})
