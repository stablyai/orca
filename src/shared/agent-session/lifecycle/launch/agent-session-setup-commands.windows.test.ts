import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { agentSessionSignInCommand } from './agent-session-setup-commands'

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

  it('runs login when no profile is injected', async () => {
    expect(await signIn({ ORCA_CLAUDE_PROFILE_POINTER: 'pointer' })).toEqual({})
  })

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

  it('keeps a config dir the user changed after injection', async () => {
    expect(
      await signIn({ CLAUDE_CONFIG_DIR: USER, ORCA_CLAUDE_INJECTED_CONFIG_DIR: INJECTED })
    ).toEqual({ CLAUDE_CONFIG_DIR: USER })
  })
})
