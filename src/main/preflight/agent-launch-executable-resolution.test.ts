import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { _resetAgentExecutableIdentityCache } from './agent-executable-identity'
import {
  configuredInvocationHead,
  locateInvocationHead,
  parseInvocation
} from './agent-launch-command-head'
import { canonicalizeAgentLaunchExecutable } from './agent-launch-executable-resolution'
import { buildInvocationHeadPlan } from './agent-launch-invocation-plan'
import { detectInstalledAgents } from './installed-agent-detection'

const STEP_CODE_LINES = [
  'step - AI coding assistant with read, bash, edit, write tools',
  '  ~/.stepcode/config.toml         Settings: models, compaction, permissions'
]

const SMALLSTEP_LINES = [
  'NAME',
  '  step -- plumbing for distributed systems',
  'USAGE',
  '  step <command> [arguments]'
]

const originalPath = process.env.PATH
const originalWinPath = process.env.Path
const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-step-launch-')))
  tempDirs.push(dir)
  return dir
}

async function writeFakeCli(dir: string, name: string, lines: readonly string[]): Promise<string> {
  const filePath = path.join(dir, name)
  const body = `${['#!/bin/sh', ...lines.map((line) => `printf '%s\\n' '${line}'`)].join('\n')}\n`
  await writeFile(filePath, body, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

function setTestPath(dirs: readonly string[]): void {
  const joined = dirs.join(path.delimiter)
  process.env.PATH = joined
  if (process.platform === 'win32') {
    process.env.Path = joined
  }
}

afterEach(async () => {
  _resetAgentExecutableIdentityCache()
  if (originalPath === undefined) {
    delete process.env.PATH
  } else {
    process.env.PATH = originalPath
  }
  if (originalWinPath === undefined) {
    delete process.env.Path
  } else {
    process.env.Path = originalWinPath
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('canonicalizeAgentLaunchExecutable', () => {
  it('resolves the executable and agent command with the supplied spawn PATH', async () => {
    const stepCodeDir = await createTempDir()
    const smallstepDir = await createTempDir()
    const stepPath = await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)
    await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)
    setTestPath([smallstepDir])

    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "step --model 'step-5' -- 'hello world'",
      agentCommand: "step --model 'step-5'",
      platform: process.platform,
      shell: 'posix',
      env: {
        PATH: [stepCodeDir, '/usr/bin', '/bin'].join(path.delimiter),
        HOME: tmpdir()
      },
      cwd: tmpdir()
    })

    expect(result.command).toBe(
      `${quoteStartupArg(stepPath, 'posix')} --model 'step-5' -- 'hello world'`
    )
    expect(result.agentCommand).toBe(`${quoteStartupArg(stepPath, 'posix')} --model 'step-5'`)

    const fallback = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "step -- 'hello'",
      platform: process.platform,
      shell: 'posix',
      env: {
        PATH: [stepCodeDir, '/usr/bin', '/bin'].join(path.delimiter),
        HOME: tmpdir()
      },
      cwd: tmpdir()
    })
    expect(fallback.command).toBe(`${quoteStartupArg(stepPath, 'posix')} -- 'hello'`)
    expect(fallback.agentCommand).toBeUndefined()
  })

  it('refuses Smallstep and unverified executables', async () => {
    const smallstepDir = await createTempDir()
    await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)
    const stepCodeDir = await createTempDir()
    await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)
    setTestPath([stepCodeDir])

    await expect(
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command: "step -- 'hello'",
        platform: process.platform,
        shell: 'posix',
        env: { PATH: smallstepDir, HOME: tmpdir() },
        cwd: tmpdir()
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
    await expect(
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command: "step -- 'hello'",
        platform: process.platform,
        shell: 'posix',
        env: { HOME: tmpdir() },
        cwd: tmpdir()
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('supports script-runtime and env PATH wrappers', async () => {
    const dir = await createTempDir()
    const scriptPath = path.join(dir, 'step-wrapper.mjs')
    await writeFile(
      scriptPath,
      `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
      'utf8'
    )
    const env = {
      PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      HOME: tmpdir()
    }
    const physicalNodePath = await realpath(process.execPath)
    const nodeResult = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: `"${process.execPath}" --no-warnings "${scriptPath}" -- 'hello'`,
      agentCommand: `"${process.execPath}" --no-warnings "${scriptPath}"`,
      platform: process.platform,
      shell: 'posix',
      env,
      cwd: dir
    })
    expect(nodeResult.command).toBe(
      `${quoteStartupArg(physicalNodePath, 'posix')} --no-warnings ${quoteStartupArg(scriptPath, 'posix')} -- 'hello'`
    )
    expect(nodeResult.agentCommand).toBe(
      `${quoteStartupArg(physicalNodePath, 'posix')} --no-warnings ${quoteStartupArg(scriptPath, 'posix')}`
    )
    const relativeNodeResult = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: `"${process.execPath}" --no-warnings ./step-wrapper.mjs -- 'hello'`,
      agentCommand: `"${process.execPath}" --no-warnings ./step-wrapper.mjs`,
      platform: process.platform,
      shell: 'posix',
      env,
      cwd: dir
    })
    expect(relativeNodeResult.command).toBe(
      `${quoteStartupArg(physicalNodePath, 'posix')} --no-warnings ${quoteStartupArg(scriptPath, 'posix')} -- 'hello'`
    )

    const shadowedDir = await createTempDir()
    await writeFakeCli(shadowedDir, 'step', SMALLSTEP_LINES)
    const scopedDir = await createTempDir()
    const scopedStepPath = await writeFakeCli(scopedDir, 'step', STEP_CODE_LINES)
    const wrapperEnv = {
      PATH: [shadowedDir, '/usr/bin', '/bin'].join(path.delimiter),
      HOME: tmpdir()
    }
    const envOuter = await resolveCommandOnLocalPath('env', {
      platform: process.platform,
      env: wrapperEnv,
      cwd: dir
    })
    const envResult = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: `env PATH="${scopedDir}" step -- 'hello'`,
      agentCommand: `env PATH="${scopedDir}" step`,
      platform: process.platform,
      shell: 'posix',
      env: wrapperEnv,
      cwd: dir
    })
    expect(envOuter).toBeTruthy()
    const physicalEnvOuter = await realpath(envOuter!)
    expect(envResult.command).toBe(
      `${quoteStartupArg(physicalEnvOuter, 'posix')} PATH="${scopedDir}" ${quoteStartupArg(scopedStepPath, 'posix')} -- 'hello'`
    )
    expect(envResult.agentCommand).toBe(
      `${quoteStartupArg(physicalEnvOuter, 'posix')} PATH="${scopedDir}" ${quoteStartupArg(scopedStepPath, 'posix')}`
    )
  })

  it('preserves the runtime wrapper role when node resolves to a differently named binary', async () => {
    const dir = await createTempDir()
    const realNodePath = path.join(dir, 'node-real')
    await writeFile(realNodePath, '#!/bin/sh\nexit 1\n', 'utf8')
    await chmod(realNodePath, 0o755)
    await symlink(realNodePath, path.join(dir, 'node'))
    const scriptPath = path.join(dir, 'step-wrapper.mjs')
    await writeFile(
      scriptPath,
      `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
      'utf8'
    )

    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "node --no-warnings ./step-wrapper.mjs -- 'hello'",
      agentCommand: 'node --no-warnings ./step-wrapper.mjs',
      platform: process.platform,
      shell: 'posix',
      env: { PATH: dir, HOME: dir },
      cwd: dir
    })
    expect(result.command).toBe(
      `${quoteStartupArg(realNodePath, 'posix')} --no-warnings ${quoteStartupArg(scriptPath, 'posix')} -- 'hello'`
    )
    expect(result.agentCommand).toBe(
      `${quoteStartupArg(realNodePath, 'posix')} --no-warnings ${quoteStartupArg(scriptPath, 'posix')}`
    )

    await unlink(path.join(dir, 'node'))
    const restore = () =>
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        ...result,
        platform: process.platform,
        shell: 'posix',
        env: { PATH: dir, HOME: dir },
        cwd: dir
      })
    await expect(restore()).resolves.toEqual(result)
    await writeFile(scriptPath, SMALLSTEP_LINES.join('\n'), 'utf8')
    await expect(restore()).rejects.toThrow(/identity verification/)
  })

  it('pins symlinked launch heads to physical paths before link repointing', async () => {
    const root = await createTempDir()
    const versionA = path.join(root, 'version-a')
    const versionB = path.join(root, 'version-b')
    await mkdir(versionA)
    await mkdir(versionB)
    const stepA = await writeFakeCli(versionA, 'step', STEP_CODE_LINES)
    await writeFakeCli(versionB, 'step', SMALLSTEP_LINES)
    const current = path.join(root, 'current')
    await symlink(versionA, current, 'dir')
    const env = { PATH: current, HOME: root }
    const input = {
      agent: 'step' as const,
      command: "step --model 'step-5' -- 'hello world'",
      agentCommand: "step --model 'step-5'",
      platform: process.platform,
      shell: 'posix' as const,
      env,
      cwd: root
    }

    const result = await canonicalizeAgentLaunchExecutable(input)
    const physicalStep = await realpath(stepA)
    expect(result.command).toBe(
      `${quoteStartupArg(physicalStep, 'posix')} --model 'step-5' -- 'hello world'`
    )
    expect(result.agentCommand).toBe(`${quoteStartupArg(physicalStep, 'posix')} --model 'step-5'`)
    expect(result.command).not.toContain(current)

    await unlink(current)
    await symlink(versionB, current, 'dir')
    expect(result.command).toBe(
      `${quoteStartupArg(physicalStep, 'posix')} --model 'step-5' -- 'hello world'`
    )
    expect(result.agentCommand).toBe(`${quoteStartupArg(physicalStep, 'posix')} --model 'step-5'`)
    await expect(canonicalizeAgentLaunchExecutable(input)).rejects.toThrow(
      /Refusing to launch Step Code/
    )
  })

  it('resolves a leading POSIX PATH assignment and preserves it on rewrite', async () => {
    const stepCodeDir = await createTempDir()
    const smallstepDir = await createTempDir()
    const stepPath = await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)
    await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)
    setTestPath([smallstepDir])

    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: `PATH="${stepCodeDir}" step --model 'step-5' -- 'hello world'`,
      agentCommand: `PATH="${stepCodeDir}" step --model 'step-5'`,
      platform: process.platform,
      shell: 'posix',
      env: {
        PATH: [smallstepDir, '/usr/bin', '/bin'].join(path.delimiter),
        HOME: tmpdir()
      },
      cwd: tmpdir()
    })
    expect(result.command).toBe(
      `PATH="${stepCodeDir}" ${quoteStartupArg(stepPath, 'posix')} --model 'step-5' -- 'hello world'`
    )
    expect(result.agentCommand).toBe(
      `PATH="${stepCodeDir}" ${quoteStartupArg(stepPath, 'posix')} --model 'step-5'`
    )
  })

  it('resolves script traversal lexically for node and physically for bun', async () => {
    const root = await createTempDir()
    const binDir = path.join(root, 'bin')
    await mkdir(binDir)
    const nodeBin = await writeFakeCli(binDir, 'node', SMALLSTEP_LINES)
    await writeFakeCli(binDir, 'bun', SMALLSTEP_LINES)
    const front = path.join(root, 'front')
    const realChild = path.join(root, 'real', 'child')
    await mkdir(front)
    await mkdir(realChild, { recursive: true })
    await symlink(realChild, path.join(front, 'current'), 'dir')
    await writeFakeCli(front, 'step', SMALLSTEP_LINES)
    const step = await writeFakeCli(path.join(root, 'real'), 'step', STEP_CODE_LINES)
    for (const command of ['front/current/../step', 'step']) {
      const result = await canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command,
        platform: process.platform,
        shell: 'posix',
        env: { PATH: `${front}/current/..`, HOME: root },
        cwd: root
      })
      expect(result.command).toBe(quoteStartupArg(step, 'posix'))
    }
    const nodeScript = path.join(front, 'step.mjs')
    await writeFile(nodeScript, STEP_CODE_LINES.join('\n'), 'utf8')
    await writeFile(path.join(root, 'real', 'step.mjs'), SMALLSTEP_LINES.join('\n'), 'utf8')
    await writeFile(path.join(root, 'real', 'step.env'), 'STEP_TEST=1\n', 'utf8')
    const env = { PATH: [binDir, '/usr/bin', '/bin'].join(path.delimiter), HOME: root }
    const script = 'front/current/../step.mjs'

    const nodeResult = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: `node ${script} -- 'hello'`,
      agentCommand: `node ${script}`,
      platform: process.platform,
      shell: 'posix',
      env,
      cwd: root
    })
    expect(nodeResult.command).toBe(
      `${quoteStartupArg(nodeBin, 'posix')} ${quoteStartupArg(nodeScript, 'posix')} -- 'hello'`
    )
    expect(nodeResult.agentCommand).toBe(
      `${quoteStartupArg(nodeBin, 'posix')} ${quoteStartupArg(nodeScript, 'posix')}`
    )

    const tildeResult = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "node --env-file ~/front/current/../step.env ~/front/current/../step.mjs -- 'hello'",
      agentCommand: 'node --env-file ~/front/current/../step.env ~/front/current/../step.mjs',
      platform: process.platform,
      shell: 'posix',
      env,
      cwd: root
    })
    expect(tildeResult.command).toBe(
      `${quoteStartupArg(nodeBin, 'posix')} --env-file ~/front/current/../step.env ${quoteStartupArg(nodeScript, 'posix')} -- 'hello'`
    )
    expect(tildeResult.agentCommand).toBe(
      `${quoteStartupArg(nodeBin, 'posix')} --env-file ~/front/current/../step.env ${quoteStartupArg(nodeScript, 'posix')}`
    )

    await expect(
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command: `bun ${script} -- 'hello'`,
        agentCommand: `bun ${script}`,
        platform: process.platform,
        shell: 'posix',
        env,
        cwd: root
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('distinguishes home and literal tilde paths when replacing a missing saved executable', async () => {
    const root = await createTempDir()
    const home = path.join(root, 'home')
    const literal = path.join(root, '~')
    await mkdir(home)
    await mkdir(literal)
    await writeFakeCli(home, 'step', STEP_CODE_LINES)
    await writeFakeCli(literal, 'step', STEP_CODE_LINES)
    const restore = (configuredAgentCommand: string) =>
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command: `'${root}/old/step' -- '--version 한글 42'`,
        agentCommand: `'${root}/old/step'`,
        configuredAgentCommand,
        platform: process.platform,
        shell: 'posix',
        env: { HOME: home },
        cwd: root
      })
    expect((await restore('~/step')).command).toBe(`'${home}/step' -- '--version 한글 42'`)
    expect((await restore("'~/step'")).command).toBe(`'${literal}/step' -- '--version 한글 42'`)
  })

  it('restores configured env assignments when recovering a missing pinned executable', async () => {
    const root = await createTempDir()
    const stepDir = path.join(root, 'opt step dir')
    await mkdir(stepDir)
    const stepPath = await writeFakeCli(stepDir, 'step', STEP_CODE_LINES)
    const wrongDir = path.join(root, 'wrong')
    await mkdir(wrongDir)
    await writeFakeCli(wrongDir, 'step', SMALLSTEP_LINES)
    const missing = path.join(root, 'removed', 'step')
    const configured = `PATH='${stepDir}' STEP_CODING_AGENT_DIR='/tmp/step dir' step`
    const command = `FOO=bar ${quoteStartupArg(missing, 'posix')} --model 'step-5' -- 'hello world'`
    const agentCommand = `FOO=bar ${quoteStartupArg(missing, 'posix')} --model 'step-5'`
    const env = { PATH: wrongDir, HOME: root }

    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command,
      launchCommand: command,
      agentCommand,
      configuredAgentCommand: configured,
      platform: process.platform,
      shell: 'posix',
      env,
      cwd: root
    })
    const assignments = `FOO=bar PATH='${stepDir}' STEP_CODING_AGENT_DIR='/tmp/step dir'`
    expect(result.command).toBe(
      `${assignments} ${quoteStartupArg(stepPath, 'posix')} --model 'step-5' -- 'hello world'`
    )
    expect(result.launchCommand).toBe(result.command)
    expect(result.agentCommand).toBe(
      `${assignments} ${quoteStartupArg(stepPath, 'posix')} --model 'step-5'`
    )
  })

  it('accepts leading POSIX env assignments without rewriting them', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)

    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "STEP_CODING_AGENT_DIR=/tmp/x step -- 'hello'",
      agentCommand: 'STEP_CODING_AGENT_DIR=/tmp/x step',
      platform: process.platform,
      shell: 'posix',
      env: { PATH: [dir, '/usr/bin', '/bin'].join(path.delimiter), HOME: tmpdir() },
      cwd: dir
    })
    expect(result.command).toBe(
      `STEP_CODING_AGENT_DIR=/tmp/x ${quoteStartupArg(stepPath, 'posix')} -- 'hello'`
    )
    expect(result.agentCommand).toBe(
      `STEP_CODING_AGENT_DIR=/tmp/x ${quoteStartupArg(stepPath, 'posix')}`
    )
  })

  it('refuses launch when the detected binary is swapped before spawn', async () => {
    const dir = await createTempDir()
    await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    setTestPath([dir])
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([
      'step'
    ])

    await writeFakeCli(dir, 'step', SMALLSTEP_LINES)
    await expect(
      canonicalizeAgentLaunchExecutable({
        agent: 'step',
        command: "step -- 'hello'",
        platform: process.platform,
        shell: 'posix',
        env: {
          PATH: [dir, '/usr/bin', '/bin'].join(path.delimiter),
          HOME: tmpdir()
        },
        cwd: dir
      })
    ).rejects.toThrow(/Refusing to launch Step Code/)
  })

  it('adds the PowerShell call operator when rewriting a program token', async () => {
    const dir = await createTempDir()
    const stepPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    const result = await canonicalizeAgentLaunchExecutable({
      agent: 'step',
      command: "step '--' 'hello world'",
      agentCommand: "step '--' 'hello world'",
      platform: process.platform,
      shell: 'powershell',
      env: { PATH: dir, HOME: tmpdir() },
      cwd: dir
    })
    expect(result.command).toBe(`& ${quoteStartupArg(stepPath, 'powershell')} '--' 'hello world'`)
    expect(result.agentCommand).toBe(
      `& ${quoteStartupArg(stepPath, 'powershell')} '--' 'hello world'`
    )
  })
})

describe('Windows launch command paths', () => {
  const prompt = "--version 'test' $HOME & hello"

  it('reads saved PowerShell, cmd and Git Bash paths with the shell that quoted them', () => {
    const target = {
      runtime: 'node',
      executablePath: 'C:\\Node\\node.exe',
      scriptPath: "C:\\O'Brien Tools\\step.cjs"
    }
    const saved = "& 'C:\\Node\\node.exe' --no-warnings 'C:\\O''Brien Tools\\step.cjs'"
    const wrapper = configuredInvocationHead('step', saved, 'win32', 'powershell', target)
    expect(wrapper.wrapperPrefix).toEqual(['--no-warnings', "C:\\O'Brien Tools\\step.cjs"])
    expect(() =>
      configuredInvocationHead('step', saved, 'win32', 'powershell', {
        ...target,
        scriptPath: 'C:\\OBrien Tools\\step.cjs'
      })
    ).toThrow(/configured agent command is invalid/)

    const cmd = '"C:\\100"^%" Tools\\step.exe"'
    expect(configuredInvocationHead('step', cmd, 'win32', 'cmd').command).toBe(
      'C:\\100% Tools\\step.exe'
    )
    const bash = String.raw`'C:'"\\"'Plain Tools'"\\"'step.exe'`
    expect(configuredInvocationHead('step', bash, 'win32', 'posix').command).toBe(
      'C:\\Plain Tools\\step.exe'
    )
  })

  it('accepts a double-quoted Windows runtime script path and keeps the prompt intact', () => {
    const override = 'node --no-warnings "D:\\Folder With Space\\step.js"'
    const startup = buildAgentStartupPlan({
      agent: 'step',
      prompt,
      cmdOverrides: { step: override },
      platform: 'win32',
      shell: 'posix'
    })
    expect(startup).not.toBeNull()
    const configured = configuredInvocationHead('step', override, 'win32', 'posix')
    const invocation = parseInvocation(startup!.launchCommand, 'posix', {
      platform: 'win32',
      configured
    })
    expect(invocation.tokens.slice(0, 3)).toEqual([
      'node',
      '--no-warnings',
      'D:\\Folder With Space\\step.js'
    ])
    expect(invocation.tokens.at(-1)).toBe(prompt)
    const located = locateInvocationHead(invocation, 'posix', 'step', configured)
    const plan = buildInvocationHeadPlan({ located, configured, setupEnv: {}, platform: 'win32' })
    expect(plan.wrapperKind).toBe('runtime')
    expect(plan.script?.spec.token).toBe('D:\\Folder With Space\\step.js')
  })

  it('accepts a double-quoted Windows direct executable path', () => {
    const override = '"D:\\Folder With Space\\step.exe"'
    const startup = buildAgentStartupPlan({
      agent: 'step',
      prompt: 'hello',
      cmdOverrides: { step: override },
      platform: 'win32',
      shell: 'posix'
    })
    expect(startup).not.toBeNull()
    const configured = configuredInvocationHead('step', override, 'win32', 'posix')
    const invocation = parseInvocation(startup!.launchCommand, 'posix', {
      platform: 'win32',
      configured
    })
    expect(invocation.tokens[0]).toBe('D:\\Folder With Space\\step.exe')
    const located = locateInvocationHead(invocation, 'posix', 'step', configured)
    const plan = buildInvocationHeadPlan({ located, configured, setupEnv: {}, platform: 'win32' })
    expect(plan.wrapperKind).toBe('direct')
    expect(plan.outer.token).toBe('D:\\Folder With Space\\step.exe')
  })

  it('still refuses expansions and unsupported shell syntax in role tokens', () => {
    const configured = configuredInvocationHead(
      'step',
      'node --no-warnings "D:\\Folder\\step.js"',
      'win32',
      'posix'
    )
    expect(() =>
      parseInvocation('node --no-warnings "D:\\Folder\\step-$(id).js"', 'posix', {
        platform: 'win32',
        configured
      })
    ).toThrow(/Refusing to launch Step Code/)
    expect(() =>
      parseInvocation('node --no-warnings "D:\\Folder\\step-`id`.js"', 'posix', {
        platform: 'win32',
        configured
      })
    ).toThrow(/Refusing to launch Step Code/)
    expect(() =>
      parseInvocation('node --no-warnings "D:\\Folder\\step.js" -- "hello', 'posix', {
        platform: 'win32',
        configured
      })
    ).toThrow(/Refusing to launch Step Code/)
  })
})
