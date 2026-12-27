import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { canonicalizeAgentLaunchExecutable } from './agent-launch-executable-resolution'
import {
  WSL_VERIFICATION_BEGIN,
  WSL_VERIFICATION_END
} from './wsl-agent-executable-identity-script'
import { runPreflightScriptInWsl } from './preflight-wsl-command'

const wslGate = vi.hoisted(() => ({
  assertWslDistroRunningForExec: vi.fn(async () => {}),
  runAsWslLaunchUserAct: vi.fn(
    async (_launch: unknown, act: () => Promise<unknown>): Promise<unknown> => act()
  )
}))

vi.mock('../wsl/discovery/wsl-background-exec-gate', () => wslGate)
vi.mock('./preflight-wsl-command', () => ({
  runPreflightScriptInWsl: vi.fn()
}))

const STEP_CODE_MARKERS = [
  'step - AI coding assistant with read, bash, edit, write tools',
  '~/.stepcode/config.toml Settings: models, compaction, permissions'
]
const SMALLSTEP_MARKERS = ['step -- plumbing for distributed systems']
const tempDirs: string[] = []

function wslResult(
  code: number,
  stdout = '',
  overrides: Partial<Awaited<ReturnType<typeof runPreflightScriptInWsl>>> = {}
) {
  return {
    environmentResolved: true,
    code,
    stdout,
    stderr: '',
    timedOut: false,
    outputTruncated: false,
    ...overrides
  }
}

async function createTempDir(prefix = 'orca-wsl-launch-'): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

async function writeExecutable(
  dir: string,
  name: string,
  markers: readonly string[]
): Promise<string> {
  await mkdir(dir, { recursive: true })
  const filePath = path.join(dir, name)
  await writeFile(
    filePath,
    `#!/bin/sh\n: <<'__MARKERS__'\n${markers.join('\n')}\n__MARKERS__\n`,
    'utf8'
  )
  await chmod(filePath, 0o755)
  return filePath
}

function installGuestRunner(pathEnv: string, home: string): void {
  vi.mocked(runPreflightScriptInWsl).mockImplementation(
    async (_target, script, timeoutMs, options = {}) => {
      const result = await runProcess({
        program: '/bin/sh',
        args: ['-c', script],
        ...(options.cwd ? { cwd: options.cwd } : {}),
        env: { PATH: pathEnv, HOME: home, LANG: 'C' },
        timeoutMs,
        maxOutputBytes: options.maxOutputBytes ?? 64 * 1024
      })
      return wslResult(result.code ?? 1, result.stdout, {
        stderr: result.stderr,
        timedOut: result.timedOut,
        outputTruncated: result.outputTruncated ?? false
      })
    }
  )
}

async function canonicalizeWsl(
  command: string,
  options: {
    agentCommand?: string
    launchCommand?: string
    env: NodeJS.ProcessEnv
    cwd?: string
    target?: { distro?: string; backgroundRead?: boolean }
  }
) {
  return canonicalizeAgentLaunchExecutable({
    agent: 'step',
    command,
    ...(options.launchCommand !== undefined ? { launchCommand: options.launchCommand } : {}),
    ...(options.agentCommand !== undefined ? { agentCommand: options.agentCommand } : {}),
    platform: process.platform,
    shell: 'posix',
    env: options.env,
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    wsl: options.target ?? { distro: 'Ubuntu' }
  })
}

beforeEach(() => {
  wslGate.assertWslDistroRunningForExec.mockReset()
  wslGate.assertWslDistroRunningForExec.mockImplementation(async () => {})
  wslGate.runAsWslLaunchUserAct.mockClear()
  vi.mocked(runPreflightScriptInWsl).mockReset()
})

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('WSL launch executable verification', () => {
  it('rewrites the executable and prompt separator while pinning launchCommand and agentCommand', async () => {
    const root = await createTempDir()
    const stepDir = path.join(root, 'Step Code dir')
    const stepPath = await writeExecutable(stepDir, 'step', STEP_CODE_MARKERS)
    installGuestRunner(stepDir, root)
    const command = "step --model 'step-5' -- 'hello world'"
    const agentCommand = "step --model 'step-5'"

    const result = await canonicalizeWsl(command, {
      agentCommand,
      launchCommand: command,
      env: { PATH: stepDir, HOME: root, SECRET_TOKEN: 'top-secret' },
      cwd: root
    })
    const pinned = quoteStartupArg(stepPath, 'posix')
    expect(result.command).toBe(`${pinned} --model 'step-5' -- 'hello world'`)
    expect(result.launchCommand).toBe(result.command)
    expect(result.agentCommand).toBe(`${pinned} --model 'step-5'`)

    const script = vi.mocked(runPreflightScriptInWsl).mock.calls[0]?.[1] ?? ''
    expect(script).not.toContain('hello world')
    expect(script).not.toContain('step-5')
    expect(script).not.toContain('top-secret')
    expect(script).not.toContain(stepDir)
    expect(script).not.toContain('--help')

    const retried = await canonicalizeWsl(result.command, {
      agentCommand: result.agentCommand,
      launchCommand: result.launchCommand,
      env: { PATH: stepDir, HOME: root },
      cwd: root,
      target: {}
    })
    expect(retried.command).toBe(result.command)

    await writeExecutable(stepDir, 'step', SMALLSTEP_MARKERS)
    await expect(
      canonicalizeWsl(result.command, {
        agentCommand: result.agentCommand,
        launchCommand: result.launchCommand,
        env: { PATH: stepDir, HOME: root },
        cwd: root
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('honors static setup PATH prefixes and rejects Smallstep or unverified paths', async () => {
    const root = await createTempDir()
    const shadowDir = path.join(root, 'shadow')
    const stepDir = path.join(root, 'Step Code dir')
    await writeExecutable(shadowDir, 'step', SMALLSTEP_MARKERS)
    const stepPath = await writeExecutable(stepDir, 'step', STEP_CODE_MARKERS)
    installGuestRunner(shadowDir, root)

    const command = `PATH='${stepDir}' step -- 'hello world'`
    const result = await canonicalizeWsl(command, {
      env: { PATH: shadowDir, HOME: root },
      cwd: root
    })
    expect(result.command).toBe(
      `PATH='${stepDir}' ${quoteStartupArg(stepPath, 'posix')} -- 'hello world'`
    )

    await writeExecutable(stepDir, 'step', SMALLSTEP_MARKERS)
    await expect(
      canonicalizeWsl(command, {
        env: { PATH: shadowDir, HOME: root },
        cwd: root
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('resolves node runtime wrappers with env-file dependencies without running them', async () => {
    const root = await createTempDir()
    const nodeDir = path.join(root, 'node-bin')
    const wrapperDir = path.join(root, 'wrapper dir')
    const nodePath = await writeExecutable(nodeDir, 'node', SMALLSTEP_MARKERS)
    await mkdir(wrapperDir, { recursive: true })
    const wrapperPath = path.join(wrapperDir, 'step-wrapper.mjs')
    await writeFile(wrapperPath, STEP_CODE_MARKERS.join('\n'), 'utf8')
    await writeFile(path.join(wrapperDir, 'step.env'), '', 'utf8')
    installGuestRunner(nodeDir, root)

    const command = "node --env-file ./step.env ./step-wrapper.mjs -- 'hello world'"
    const agentCommand = 'node --env-file ./step.env ./step-wrapper.mjs'
    const result = await canonicalizeWsl(command, {
      agentCommand,
      launchCommand: command,
      env: { PATH: nodeDir, HOME: root },
      cwd: wrapperDir
    })
    const nodeQuoted = quoteStartupArg(nodePath, 'posix')
    const wrapperQuoted = quoteStartupArg(wrapperPath, 'posix')
    expect(result.command).toBe(
      `${nodeQuoted} --env-file ./step.env ${wrapperQuoted} -- 'hello world'`
    )
    expect(result.agentCommand).toBe(`${nodeQuoted} --env-file ./step.env ${wrapperQuoted}`)

    await rm(path.join(wrapperDir, 'step.env'))
    await expect(
      canonicalizeWsl(command, {
        agentCommand,
        env: { PATH: nodeDir, HOME: root },
        cwd: wrapperDir
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('refuses malformed, missing, nonabsolute, truncated, or timed-out path records', async () => {
    const root = await createTempDir()
    const valid = `${WSL_VERIFICATION_BEGIN}\0/opt/Step Code/step\0\0\0${WSL_VERIFICATION_END}`
    const invalidRecords = [
      '',
      `${WSL_VERIFICATION_BEGIN}\0\0\0\0${WSL_VERIFICATION_END}`,
      `${WSL_VERIFICATION_BEGIN}\0relative/step\0\0\0${WSL_VERIFICATION_END}`,
      `${WSL_VERIFICATION_BEGIN}\0/opt/step\0\0${WSL_VERIFICATION_END}`,
      `${WSL_VERIFICATION_BEGIN}\0/opt/step\0\0\0\0${WSL_VERIFICATION_END}`,
      valid.replace('step', 'step\n'),
      valid.replace(WSL_VERIFICATION_END, 'WRONG')
    ]
    for (const record of invalidRecords) {
      vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(wslResult(0, record))
      await expect(
        canonicalizeWsl("step -- 'hello'", { env: { PATH: root, HOME: root }, cwd: root })
      ).rejects.toThrow(/Refusing to launch Step Code/)
    }
    for (const override of [{ timedOut: true }, { outputTruncated: true }, { code: 1 }] as const) {
      vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(
        wslResult('code' in override ? (override.code ?? 0) : 0, valid, override)
      )
      await expect(
        canonicalizeWsl("step -- 'hello'", { env: { PATH: root, HOME: root }, cwd: root })
      ).rejects.toThrow(/Refusing to launch Step Code/)
    }
  })

  it('pins symlinked PATH executables to their physical path before later repointing', async () => {
    const root = await createTempDir()
    const versionA = path.join(root, 'version-a')
    const versionB = path.join(root, 'version-b')
    const stepPath = await writeExecutable(versionA, 'step', STEP_CODE_MARKERS)
    await writeExecutable(versionB, 'step', SMALLSTEP_MARKERS)
    const current = path.join(root, 'current')
    await symlink(versionA, current)
    installGuestRunner(current, root)

    const result = await canonicalizeWsl("step -- 'hello world'", {
      env: { PATH: current, HOME: root },
      cwd: root
    })
    expect(result.command).toBe(
      `${quoteStartupArg(await realpath(stepPath), 'posix')} -- 'hello world'`
    )
    expect(result.command).not.toContain(current)

    await unlink(current)
    await symlink(versionB, current)
    await expect(
      canonicalizeWsl("step -- 'hello world'", {
        env: { PATH: current, HOME: root },
        cwd: root
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('never reads a stopped WSL distro for a background launch', async () => {
    const root = await createTempDir()
    const stepDir = path.join(root, 'step')
    await writeExecutable(stepDir, 'step', STEP_CODE_MARKERS)
    wslGate.assertWslDistroRunningForExec.mockRejectedValueOnce(
      new Error('distro stopped: secret-token')
    )
    vi.mocked(runPreflightScriptInWsl).mockImplementation(async () => {
      throw new Error('wsl.exe must not run')
    })

    const error = await canonicalizeWsl("step -- 'hello'", {
      env: { PATH: stepDir, HOME: root },
      cwd: root,
      target: { distro: 'Ubuntu', backgroundRead: true }
    }).catch((caught: unknown) => caught)
    expect(String(error)).toMatch(/Refusing to launch Step Code:.*stopped/)
    expect(String(error)).not.toContain('secret-token')
    expect(runPreflightScriptInWsl).not.toHaveBeenCalled()
  })
})
