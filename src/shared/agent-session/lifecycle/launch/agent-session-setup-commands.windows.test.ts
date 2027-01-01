import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { agentSessionSignInCommand, customAgentSignInCommand } from './agent-session-setup-commands'

const CLAUDE_ENV = [
  'CLAUDE_CONFIG_DIR',
  'ORCA_CLAUDE_INJECTED_CONFIG_DIR',
  'ORCA_CLAUDE_USER_CONFIG_DIR',
  'ORCA_CLAUDE_PROFILE_POINTER'
]
const INJECTED = 'C:\\Users\\a b (x86)\\injected&x'
const USER = 'C:\\Users\\a b (x86)\\user&y'

// Why native: the sign-in line is only correct if real cmd.exe parses it that way.
describe.skipIf(process.platform !== 'win32')('Claude system sign-in in cmd.exe', () => {
  let root = ''
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-cmd-sign-in-'))
    await writeFile(join(root, 'claude.cmd'), '@set > "%~dp0login-env.txt"\r\n')
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  async function signIn(vars: Record<string, string>): Promise<Record<string, string>> {
    await rm(join(root, 'login-env.txt'), { force: true })
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !CLAUDE_ENV.includes(key.toUpperCase()))
    )
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
    Object.assign(env, vars, { [pathKey]: `${root};${env[pathKey] ?? ''}` })
    // Why stdin: a line with quotes is typed at the prompt (shell-args.ts), where an undefined %VAR% stays literal.
    const result = await runProcess({
      program: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/q'],
      cwd: root,
      env,
      input: `${agentSessionSignInCommand('claude', { account: 'system', remote: false, shell: 'cmd' })}\r\n`
    })
    const dump = await readFile(join(root, 'login-env.txt'), 'utf8').catch(() => null)
    expect(dump, JSON.stringify(result)).not.toBeNull()
    return Object.fromEntries(
      (dump ?? '')
        .split(/\r?\n/)
        .map((line) => [
          line.slice(0, line.indexOf('=')).toUpperCase(),
          line.slice(line.indexOf('=') + 1)
        ])
        .filter(([name]) => CLAUDE_ENV.includes(name))
    )
  }

  it('restores the saved user config dir', async () => {
    expect(
      await signIn({
        CLAUDE_CONFIG_DIR: INJECTED,
        ORCA_CLAUDE_INJECTED_CONFIG_DIR: INJECTED,
        ORCA_CLAUDE_USER_CONFIG_DIR: USER,
        ORCA_CLAUDE_PROFILE_POINTER: 'pointer'
      })
    ).toEqual({ CLAUDE_CONFIG_DIR: USER, ORCA_CLAUDE_USER_CONFIG_DIR: USER })
  })

  it('clears the injected config dir when no user dir was saved', async () => {
    expect(
      await signIn({ CLAUDE_CONFIG_DIR: INJECTED, ORCA_CLAUDE_INJECTED_CONFIG_DIR: INJECTED })
    ).toEqual({})
  })
})

describe.skipIf(process.platform !== 'win32')('custom ACP sign-in on Windows shells', () => {
  let root = ''
  let plainCmd = ''
  let commaCmd = ''
  let marker = ''

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-custom-sign-in-'))
    marker = join(root, 'ran.txt')
    plainCmd = join(root, 'vibe.cmd')
    await writeFile(plainCmd, `@echo PLAIN:%*>"${marker}"\r\n`)
    // Mimics npm's sibling .ps1 shim that PowerShell prefers over .cmd under Restricted policy.
    await writeFile(join(root, 'vibe.ps1'), 'Write-Output "PS1"\r\n')
    const commaDir = join(root, 'a,b')
    await mkdir(commaDir, { recursive: true })
    commaCmd = join(commaDir, 'vibe.cmd')
    await writeFile(commaCmd, `@echo COMMA:%*>"${marker}"\r\n`)
  })

  afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

  it('runs a bare npm-style CLI in PowerShell under Restricted execution policy', async () => {
    await rm(marker, { force: true })
    const command = customAgentSignInCommand(['vibe', 'login'], 'powershell')
    expect(command).toBeTruthy()
    const env = { ...process.env }
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
    env[pathKey] = `${root};${env[pathKey] ?? ''}`
    const result = await runProcess({
      program: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Restricted', '-Command', command!],
      cwd: root,
      env
    })
    expect(result.code, result.stderr).toBe(0)
    expect((await readFile(marker, 'utf8')).trim()).toBe('PLAIN:login')
  })

  it('runs Windows paths containing commas in PowerShell and cmd.exe', async () => {
    await rm(marker, { force: true })
    const psCommand = customAgentSignInCommand([commaCmd, 'login'], 'powershell')
    expect(psCommand).toBeTruthy()
    const psResult = await runProcess({
      program: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Restricted', '-Command', psCommand!],
      cwd: root
    })
    expect(psResult.code, psResult.stderr).toBe(0)
    expect((await readFile(marker, 'utf8')).trim()).toBe('COMMA:login')

    await rm(marker, { force: true })
    const cmdCommand = customAgentSignInCommand([commaCmd, 'login'], 'cmd')
    expect(cmdCommand).toBeTruthy()
    const cmdResult = await runProcess({
      program: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/q'],
      cwd: root,
      input: `${cmdCommand}\r\n`
    })
    expect(cmdResult.code, cmdResult.stderr).toBe(0)
    expect((await readFile(marker, 'utf8')).trim()).toBe('COMMA:login')
  })

  it('keeps backslashes when running a Windows path in Git Bash', async () => {
    const gitBashPath = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
    ].find((candidate) => existsSync(candidate))
    if (!gitBashPath) {
      return
    }
    await rm(marker, { force: true })
    const command = customAgentSignInCommand([plainCmd, 'login'], 'posix')
    expect(command).toBeTruthy()
    const result = await runProcess({
      program: gitBashPath,
      args: ['-lc', command!],
      cwd: root
    })
    expect(result.code, result.stderr).toBe(0)
    expect((await readFile(marker, 'utf8')).trim()).toBe('PLAIN:login')
  })
})
