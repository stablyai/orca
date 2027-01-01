import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getFishClaudeShellFunction,
  getPosixClaudeShellFunction
} from '../../shell/launch/agents/claude-shell-function'
import { getPowerShellAgentWrappers } from '../../shell/launch/agents/powershell-agent-wrappers'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { savedLaunchConfigOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  applyClaudeAccountPinEnv,
  decodeClaudeAccountPin,
  encodeClaudeAccountPin,
  type ClaudeAccountPin
} from './claude-account-pin'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-pin-'))
  roots.push(root)
  return root
}

/** The env a terminal gets while the host selects `selected`, with `pin` laid over it. */
function pinnedEnv(
  pointer: string,
  selected: string,
  pin: ClaudeAccountPin,
  extra: Record<string, string> = {}
): Record<string, string> {
  return applyClaudeAccountPinEnv(
    {
      ...extra,
      ORCA_CLAUDE_PROFILE_POINTER: pointer,
      CLAUDE_CONFIG_DIR: selected,
      ORCA_CLAUDE_INJECTED_CONFIG_DIR: selected,
      CLAUDE_CODE_OAUTH_TOKEN: 'inherited-token',
      [CLAUDE_ACCOUNT_PIN_ENV]: encodeClaudeAccountPin(pin)
    },
    true
  ).env!
}

describe('applyClaudeAccountPinEnv', () => {
  const selection = {
    ORCA_CLAUDE_PROFILE_POINTER: '/data/claude-profiles/selected-host',
    CLAUDE_CONFIG_DIR: '/data/claude-profiles/b',
    ORCA_CLAUDE_INJECTED_CONFIG_DIR: '/data/claude-profiles/b',
    CLAUDE_CODE_OAUTH_TOKEN: 'inherited-token',
    TERM: 'xterm-256color'
  }

  it('runs a folder pin as the terminal’s own folder and drops every inherited env login', () => {
    const pin = encodeClaudeAccountPin({ kind: 'config-dir', configDir: '/data/claude-profiles/a' })
    // Windows reads env names in any case, so a recorded lowercase token must go as well.
    const env = {
      ...selection,
      claude_code_oauth_token: 'recorded-token',
      ANTHROPIC_API_KEY: 'inherited-key',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer recorded'
    }
    expect(applyClaudeAccountPinEnv({ ...env, [CLAUDE_ACCOUNT_PIN_ENV]: pin }, true)).toEqual({
      env: {
        ORCA_CLAUDE_PROFILE_POINTER: '/data/claude-profiles/selected-host',
        CLAUDE_CONFIG_DIR: '/data/claude-profiles/a',
        ORCA_CLAUDE_PINNED_CONFIG_DIR: '/data/claude-profiles/a',
        TERM: 'xterm-256color'
      },
      envToDelete: [
        'ORCA_CLAUDE_INJECTED_CONFIG_DIR',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'AWS_BEARER_TOKEN_BEDROCK',
        'ANTHROPIC_CUSTOM_HEADERS'
      ]
    })
  })

  it('drops a header only a persistent daemon may hold, and sends this process’s own other header', () => {
    const pin = encodeClaudeAccountPin({ kind: 'config-dir', configDir: '/data/claude-profiles/a' })
    const pinned = { ...selection, [CLAUDE_ACCOUNT_PIN_ENV]: pin }
    expect(applyClaudeAccountPinEnv(pinned, true, {}).envToDelete).toContain(
      'ANTHROPIC_CUSTOM_HEADERS'
    )
    const own = applyClaudeAccountPinEnv(pinned, true, { ANTHROPIC_CUSTOM_HEADERS: 'X-Trace: 1' })
    expect(own.env?.ANTHROPIC_CUSTOM_HEADERS).toBe('X-Trace: 1')
    expect(own.envToDelete).not.toContain('ANTHROPIC_CUSTOM_HEADERS')
  })

  it('runs System default in the user’s own folder, or Claude’s default one', () => {
    const pin = encodeClaudeAccountPin({ kind: 'system-default' })
    expect(
      applyClaudeAccountPinEnv(
        {
          ...selection,
          ORCA_CLAUDE_USER_CONFIG_DIR: '/home/me/claude',
          [CLAUDE_ACCOUNT_PIN_ENV]: pin
        },
        true
      )
    ).toEqual({
      env: {
        CLAUDE_CONFIG_DIR: '/home/me/claude',
        ORCA_CLAUDE_USER_CONFIG_DIR: '/home/me/claude',
        CLAUDE_CODE_OAUTH_TOKEN: 'inherited-token',
        TERM: 'xterm-256color'
      },
      envToDelete: [
        'ORCA_CLAUDE_INJECTED_CONFIG_DIR',
        'ORCA_CLAUDE_PINNED_CONFIG_DIR',
        'ORCA_CLAUDE_PROFILE_POINTER'
      ]
    })
    expect(
      applyClaudeAccountPinEnv({ ...selection, [CLAUDE_ACCOUNT_PIN_ENV]: pin }, true).envToDelete
    ).toEqual([
      'ORCA_CLAUDE_INJECTED_CONFIG_DIR',
      'ORCA_CLAUDE_PINNED_CONFIG_DIR',
      'ORCA_CLAUDE_PROFILE_POINTER',
      'CLAUDE_CONFIG_DIR'
    ])
  })

  it('applies no pin to a terminal it cannot pin or a malformed pin, nor a pinned folder without one', () => {
    const pin = encodeClaudeAccountPin({ kind: 'config-dir', configDir: '/data/claude-profiles/a' })
    expect(
      applyClaudeAccountPinEnv({ ...selection, [CLAUDE_ACCOUNT_PIN_ENV]: pin }, false)
    ).toEqual({ env: selection, envToDelete: [] })
    expect(
      applyClaudeAccountPinEnv(
        { ...selection, [CLAUDE_ACCOUNT_PIN_ENV]: '{"kind":"config-dir"}' },
        true
      )
    ).toEqual({ env: selection, envToDelete: [] })
    // The shell functions launch in that folder ahead of the selection, so only a pin may name it.
    const named = { ORCA_CLAUDE_PINNED_CONFIG_DIR: '/elsewhere' }
    expect(applyClaudeAccountPinEnv({ ...selection, ...named }, false)).toEqual({
      env: selection,
      envToDelete: ['ORCA_CLAUDE_PINNED_CONFIG_DIR']
    })
    expect(applyClaudeAccountPinEnv(selection, false, named)).toEqual({
      env: selection,
      envToDelete: ['ORCA_CLAUDE_PINNED_CONFIG_DIR']
    })
  })

  it('round-trips both pins and rejects anything else', () => {
    for (const pin of [
      {
        kind: 'config-dir',
        configDir: 'C:\\Users\\me\\AppData\\Roaming\\orca\\claude-profiles\\a'
      },
      { kind: 'system-default' }
    ] as const) {
      expect(decodeClaudeAccountPin(encodeClaudeAccountPin(pin))).toEqual(pin)
    }
    for (const value of [
      undefined,
      '',
      'not json',
      'null',
      '{"kind":"other"}',
      '{"kind":"config-dir","configDir":" "}'
    ]) {
      expect(decodeClaudeAccountPin(value)).toBeNull()
    }
  })
})

function outputLines(stdout: string): string[] {
  return stdout.split(/\r?\n/).filter((line) => line !== '')
}

/** The mock `claude` first, then the system tools the shell functions call, such as `env`. */
function posixPath(bin: string): string {
  return `${bin}:/usr/bin:/bin`
}

function resolvePosixTool(name: string): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
  const resolved = result.status === 0 ? result.stdout.trim() : ''
  return resolved.startsWith('/') ? resolved : null
}

// Orca wraps `claude` in bash, zsh and fish; sh, dash and ksh run the binary on the spawn env.
const posixShells = [
  ...['bash', 'zsh'].map((name) => ({ name, fn: getPosixClaudeShellFunction() })),
  { name: 'fish', fn: getFishClaudeShellFunction() },
  ...['sh', 'dash', 'ksh'].map((name) => ({ name, fn: '' }))
].map((shell) => ({ ...shell, path: resolvePosixTool(shell.name) }))

describe('a pinned terminal in every POSIX shell', () => {
  for (const { name, fn, path } of posixShells) {
    it.skipIf(!path)(`${name} launches every claude in the pinned folder`, () => {
      const root = makeRoot()
      const bin = join(root, 'bin')
      mkdirSync(bin)
      writeFileSync(
        join(bin, 'claude'),
        '#!/bin/sh\nprintf "%s|%s|%s\\n" "${CLAUDE_CONFIG_DIR-<unset>}" "${CLAUDE_CODE_OAUTH_TOKEN-<none>}" "$*"\n'
      )
      chmodSync(join(bin, 'claude'), 0o755)
      const [homeA, homeB, homeC] = ['a', 'b', 'c'].map((home) => join(root, `claude-${home}`))
      const pointer = join(root, 'selected-host')
      const run = (pin: ClaudeAccountPin): string[] => {
        writeFileSync(pointer, homeB)
        const script = [
          fn,
          'claude --resume s',
          'printf %s "$ORCA_TEST_NEXT_HOME" > "$ORCA_TEST_POINTER"',
          'claude'
        ].join('\n')
        const result = spawnSync(path!, ['-c', script], {
          env: pinnedEnv(pointer, homeB, pin, {
            HOME: root,
            PATH: posixPath(bin),
            ORCA_TEST_POINTER: pointer,
            ORCA_TEST_NEXT_HOME: homeC
          }),
          encoding: 'utf8'
        })
        expect(result.stderr).toBe('')
        return outputLines(result.stdout)
      }
      // The selection moving to C later changes nothing: the terminal stays where it was moved.
      expect(run({ kind: 'config-dir', configDir: homeA })).toEqual([
        `${homeA}|<none>|--resume s`,
        `${homeA}|<none>|`
      ])
      expect(run({ kind: 'system-default' })).toEqual([
        '<unset>|inherited-token|--resume s',
        '<unset>|inherited-token|'
      ])
    })
  }
})

describe('a pinned terminal whose startup files export the user’s own folder and login', () => {
  for (const { name, fn, path } of posixShells.filter((shell) => shell.fn)) {
    it.skipIf(!path)(`${name} still launches claude on the pinned folder’s login`, () => {
      const root = makeRoot()
      const bin = join(root, 'bin')
      mkdirSync(bin)
      writeFileSync(
        join(bin, 'claude'),
        '#!/bin/sh\nprintf "%s|%s|%s\\n" "${CLAUDE_CONFIG_DIR-<unset>}" "${ANTHROPIC_API_KEY-<none>}" "${ANTHROPIC_CUSTOM_HEADERS-<none>}"\n'
      )
      chmodSync(join(bin, 'claude'), 0o755)
      const [homeA, homeB, own] = ['a', 'b', 'own'].map((home) => join(root, `claude-${home}`))
      const pointer = join(root, 'selected-host')
      writeFileSync(pointer, homeB)
      const header = "'Authorization: Bearer startup'"
      const exportOwn =
        name === 'fish'
          ? `set -gx CLAUDE_CONFIG_DIR "$ORCA_CLAUDE_USER_CONFIG_DIR"; set -gx ANTHROPIC_API_KEY startup-key; set -gx ANTHROPIC_CUSTOM_HEADERS ${header}`
          : `export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_USER_CONFIG_DIR" ANTHROPIC_API_KEY=startup-key ANTHROPIC_CUSTOM_HEADERS=${header}`
      const result = spawnSync(path!, ['-c', [fn, exportOwn, 'claude'].join('\n')], {
        env: pinnedEnv(
          pointer,
          homeB,
          { kind: 'config-dir', configDir: homeA },
          { HOME: root, PATH: posixPath(bin), ORCA_CLAUDE_USER_CONFIG_DIR: own }
        ),
        encoding: 'utf8'
      })
      expect(result.stderr).toBe('')
      expect(outputLines(result.stdout)).toEqual([`${homeA}|<none>|<none>`])
    })
  }
})

// An MSYS env.exe orphans claude.exe from the pane's process tree (#66274).
describe('a pinned terminal in Git Bash or MSYS zsh', () => {
  for (const { name, fn, path } of posixShells.filter(
    (shell) => shell.fn && shell.name !== 'fish'
  )) {
    it.skipIf(!path)(`${name} execs claude without env unless a login is readonly`, () => {
      // Windows reads env names in any case, so a lowercase token a startup file exports goes too.
      const root = makeRoot()
      const bin = join(root, 'bin')
      mkdirSync(bin)
      const envCalls = join(root, 'env-calls')
      writeFileSync(
        join(bin, 'env'),
        `#!/bin/sh\nprintf "env\\n" >> "${envCalls}"\nexec "${resolvePosixTool('env')}" "$@"\n`
      )
      writeFileSync(
        join(bin, 'claude'),
        '#!/bin/sh\nprintf "%s|%s|%s|%s\\n" "${CLAUDE_CONFIG_DIR-<unset>}" "${CLAUDE_CODE_OAUTH_TOKEN-<none>}" "${claude_code_oauth_token-<none>}" "${ANTHROPIC_CUSTOM_HEADERS-<none>}"\n'
      )
      chmodSync(join(bin, 'env'), 0o755)
      chmodSync(join(bin, 'claude'), 0o755)
      const [homeA, homeB] = ['a', 'b'].map((home) => join(root, `claude-${home}`))
      const pointer = join(root, 'selected-host')
      writeFileSync(pointer, homeB)
      const run = (startup: string): string[] => {
        writeFileSync(envCalls, '')
        const result = spawnSync(path!, ['-c', ['OSTYPE=msys', fn, startup, 'claude'].join('\n')], {
          env: pinnedEnv(
            pointer,
            homeB,
            { kind: 'config-dir', configDir: homeA },
            { HOME: root, PATH: posixPath(bin) }
          ),
          encoding: 'utf8'
        })
        expect(result.stderr).toBe('')
        return [...outputLines(result.stdout), ...outputLines(readFileSync(envCalls, 'utf8'))]
      }
      const exportLogins =
        "export CLAUDE_CODE_OAUTH_TOKEN=startup-token claude_code_oauth_token=startup-lower ANTHROPIC_CUSTOM_HEADERS='Authorization: Bearer startup'"
      expect(run(exportLogins)).toEqual([`${homeA}|<none>|<none>|<none>`])
      for (const readonly of [
        'CLAUDE_CODE_OAUTH_TOKEN',
        'claude_code_oauth_token ANTHROPIC_CUSTOM_HEADERS'
      ]) {
        expect(run(`${exportLogins}; readonly ${readonly}`)).toEqual([
          `${homeA}|<none>|<none>|<none>`,
          'env'
        ])
      }
    })
  }
})

describe('a pinned terminal in Windows shells', () => {
  /** `profileExport`: the user's own folder, which a PowerShell profile sets before claude runs. */
  function windowsRun(
    shell: 'powershell' | 'cmd',
    pin: ClaudeAccountPin,
    profileExport?: string
  ): string[] {
    const root = makeRoot()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(
      join(bin, 'claude.cmd'),
      '@echo off\r\nif defined CLAUDE_CONFIG_DIR (echo %CLAUDE_CONFIG_DIR%^|%*) else (echo ^<unset^>^|%*)\r\n'
    )
    const [homeB, homeC] = ['b', 'c'].map((home) => join(root, `claude-${home}`))
    const pointer = join(root, 'selected-host')
    writeFileSync(pointer, homeB)
    const ambient: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (
        value !== undefined &&
        !/^(CLAUDE_|ORCA_CLAUDE_)/i.test(key) &&
        key.toUpperCase() !== 'PATH'
      ) {
        ambient[key] = value
      }
    }
    const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    const env = pinnedEnv(pointer, homeB, pin, {
      ...ambient,
      PATH: `${bin};${system32}`,
      ORCA_TEST_POINTER: pointer,
      ORCA_TEST_NEXT_HOME: homeC,
      ...(profileExport ? { ORCA_CLAUDE_USER_CONFIG_DIR: profileExport } : {})
    })
    const script = [
      getPowerShellAgentWrappers(),
      ...(profileExport ? ['$env:CLAUDE_CONFIG_DIR = $env:ORCA_CLAUDE_USER_CONFIG_DIR'] : []),
      'claude --resume s',
      'Set-Content -NoNewline -LiteralPath $env:ORCA_TEST_POINTER -Value $env:ORCA_TEST_NEXT_HOME',
      'claude'
    ].join('\n')
    const result =
      shell === 'powershell'
        ? spawnSync(
            join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
            ['-NoProfile', '-NonInteractive', '-Command', script],
            { env, encoding: 'utf8' }
          )
        : spawnSync('cmd.exe', ['/d', '/c', 'claude --resume s & claude'], {
            env,
            encoding: 'utf8'
          })
    expect(result.error).toBeUndefined()
    expect(result.stderr).toBe('')
    return outputLines(result.stdout)
  }

  const configDir = 'C:\\pinned\\claude-a'
  const cases = [
    { pin: { kind: 'config-dir', configDir }, folder: configDir },
    { pin: { kind: 'system-default' }, folder: '<unset>' }
  ] as const
  for (const shell of ['powershell', 'cmd'] as const) {
    for (const { pin, folder } of cases) {
      it.skipIf(process.platform !== 'win32')(
        `${shell} launches every claude on a ${pin.kind} pin`,
        () => {
          expect(windowsRun(shell, pin)).toEqual([`${folder}|--resume s`, `${folder}|`])
        }
      )
    }
  }

  it.skipIf(process.platform !== 'win32')(
    'powershell keeps the pinned folder after a profile sets the user’s own one',
    () => {
      expect(
        windowsRun('powershell', { kind: 'config-dir', configDir }, 'C:\\Users\\me\\.claude')
      ).toEqual([`${configDir}|--resume s`, `${configDir}|`])
    }
  )
})

it('keeps a custom Claude agent on its pinned account after its launch is saved and resumed', () => {
  const pin = encodeClaudeAccountPin({ kind: 'config-dir', configDir: '/pinned/claude-a' })
  syncCustomCliProcessConfigs([
    { id: 'opus', name: 'Opus', command: 'claude', args: [], env: {}, hookPreset: 'claude-hooks' }
  ])
  try {
    const saved = savedLaunchConfigOf('opus', {
      agentArgs: '',
      agentEnv: { [CLAUDE_ACCOUNT_PIN_ENV]: pin, ANTHROPIC_MODEL: 'opus' }
    })
    expect(saved?.agentEnv).toEqual({
      ORCA_CUSTOM_CLI_AGENT_ID: 'opus',
      [CLAUDE_ACCOUNT_PIN_ENV]: pin
    })
    const resumed = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's' },
      cmdOverrides: {},
      platform: 'linux',
      agentEnv: saved?.agentEnv
    })
    expect(resumed?.env).toMatchObject({ [CLAUDE_ACCOUNT_PIN_ENV]: pin })
    expect(resumed?.launchConfig.agentEnv).toMatchObject({ [CLAUDE_ACCOUNT_PIN_ENV]: pin })
  } finally {
    syncCustomCliProcessConfigs([])
  }
})
