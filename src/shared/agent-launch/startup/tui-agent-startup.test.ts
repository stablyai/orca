import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  unwrapCodexStartupImageCommand,
  withCodexStartupImageCommand
} from './codex-startup-image-command'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import type { TuiAgent } from '../catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'

function promptLaunch(
  agentArgs: string,
  shell: AgentStartupShell,
  agent: TuiAgent = 'claude',
  cmdOverride?: string
): string | undefined {
  return buildAgentStartupPlan({
    agent,
    prompt: 'Reply OK',
    cmdOverrides: cmdOverride ? { [agent]: cmdOverride } : {},
    platform: shell === 'posix' ? 'darwin' : 'win32',
    shell,
    agentArgs
  })?.launchCommand
}

describe('argv prompt separator (#48072)', () => {
  it('ends option parsing so a trailing variadic flag cannot take the prompt', () => {
    expect(promptLaunch('--permission-mode auto --disallowedTools Agent', 'posix')).toBe(
      "claude '--permission-mode' 'auto' '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
  })

  it('quotes the separator so a PowerShell function or .ps1 shim forwards it', () => {
    expect(promptLaunch('--disallowedTools Agent', 'powershell')).toBe(
      "claude '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
    expect(promptLaunch('--disallowedTools Agent', 'cmd')).toBe(
      'claude "--disallowedTools" "Agent" "--" "Reply OK"'
    )
  })
})

describe('home folder in typed arguments', () => {
  it.each([
    ['--add-dir ~/notes', 'posix', "claude '--add-dir' ~/'notes' '--' 'Reply OK'"],
    ["--add-dir ~/'My Notes'", 'posix', "claude '--add-dir' ~/'My Notes' '--' 'Reply OK'"],
    ["--name '~/Work Log'", 'posix', "claude '--name' '~/Work Log' '--' 'Reply OK'"],
    ['--add-dir ~/notes', 'powershell', "claude '--add-dir' '~/notes' '--' 'Reply OK'"]
  ] as const)('%s in %s', (agentArgs, shell, launchCommand) => {
    expect(promptLaunch(agentArgs, shell)).toBe(launchCommand)
  })
})

describe('PowerShell typographic single quotes (#57253)', () => {
  it('reads a doubled typographic quote inside a single-quoted literal as one', () => {
    const parsed = tokenizeStartupCommand(
      "'Bob\u2019\u2019s \u2018\u2018x\u201A\u201A\u201B\u201B'",
      'powershell'
    )
    expect(parsed.ok && parsed.tokens).toEqual(['Bob\u2019s \u2018x\u201A\u201B'])
  })
})

describe('backslashes in POSIX double quotes', () => {
  it.each([
    [String.raw`"In German.\nShort."`, String.raw`In German.\nShort.`],
    [String.raw`"\.env$"`, String.raw`\.env$`],
    [String.raw`"\$5 \"x\" \\"`, '$5 "x" \\']
  ])('%s', (typed, word) => {
    const parsed = tokenizeStartupCommand(typed, 'posix')
    expect(parsed).toMatchObject({
      ok: true,
      tokens: [word],
      spans: [{ divergesFromShell: false }]
    })
  })
})

describe('argv reserved prompts', () => {
  // mcode 0.8.3 runs `mcode -- logout` as its logout command but opens the TUI for `mcode -- 'logout '`.
  it.each([
    ['logout', "mcode '--' 'logout '"],
    ['update', "mcode '--' 'update '"],
    ['logout now', "mcode '--' 'logout now'"]
  ])('%s', (prompt, launchCommand) => {
    const plan = buildAgentStartupPlan({
      agent: 'minimax-code',
      prompt,
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix'
    })
    expect(plan?.launchCommand).toBe(launchCommand)
    expect(plan?.followupPrompt).toBeNull()
  })

  // Pi 1.12.0 opens `@README.md summarize it` as a file and exits, and runs `pi update` as its updater.
  it.each([
    ['@README.md summarize it', 'posix', "pi ' @README.md summarize it'"],
    ['@README.md summarize it', 'powershell', "pi ' @README.md summarize it'"],
    ['@README.md summarize it', 'cmd', 'pi " @README.md summarize it"'],
    ['  \n@alice login is broken', 'posix', "pi ' @alice login is broken'"],
    ['see @README.md', 'posix', "pi 'see @README.md'"],
    ['update', 'posix', "pi 'update '"],
    ['update the docs', 'posix', "pi 'update the docs'"]
  ] as const)('keeps the Pi message %j a message in %s', (prompt, shell, launchCommand) => {
    const plan = buildAgentStartupPlan({
      agent: 'pi',
      prompt,
      cmdOverrides: {},
      platform: shell === 'posix' ? 'darwin' : 'win32',
      shell
    })
    expect(plan?.launchCommand).toBe(launchCommand)
    expect(plan?.followupPrompt).toBeNull()
  })
})

describe('Windows PTY startup-command control-byte handling', () => {
  const allAgents = Object.keys(TUI_AGENT_CONFIG).filter((key): key is TuiAgent =>
    Object.hasOwn(TUI_AGENT_CONFIG, key)
  )

  it.each([
    'first line\nsecond line',
    'first line\r\nsecond line',
    'first line\rsecond line',
    'fix bug\x03continue',
    'fix bug\x1b[201~continue',
    'fix bug\x15continue',
    'fix bug\x08\x7fcontinue'
  ])('keeps raw C0/DEL bytes out of cmd and PowerShell launchCommand: %j', (prompt) => {
    for (const shell of ['cmd', 'powershell'] as const) {
      for (const agent of allAgents) {
        const plan = buildAgentStartupPlan({
          agent,
          prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        expect(plan, `expected startup plan for ${agent} (${shell})`).not.toBeNull()
        expect(
          hasControlByte(plan!.launchCommand),
          `${agent} (${shell}) launchCommand must not contain raw C0/DEL bytes`
        ).toBe(false)

        const draftPlan = buildAgentDraftLaunchPlan({
          agent,
          draft: prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        if (draftPlan) {
          expect(
            hasControlByte(draftPlan.launchCommand),
            `${agent} (${shell}) draft launchCommand must not contain raw C0/DEL bytes`
          ).toBe(false)
        }
      }
    }
  })

  it('keeps PowerShell TAB and multiline prompts inline via backtick escapes and round-trips cleanly', () => {
    const prompt = 'func main() {\n\tfmt.Println("$HOME")\n}'
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })
    expect(plan?.launchCommand).toBe('claude \'--\' "func main() {`n`tfmt.Println(""`$HOME"")`n}"')
    expect(plan?.followupPrompt).toBeNull()
    expect(hasControlByte(plan!.launchCommand)).toBe(false)
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'powershell')
    expect(parsed.ok && parsed.tokens).toEqual(['claude', '--', prompt])
    expect(parsed.ok && parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
  })
})

describe('quoted executable override head (#62791)', () => {
  const quoted = '"C:\\Program Files\\Vendor\\agent.exe" --model fast'
  const launch = (shell: AgentStartupShell, override: string, agent: TuiAgent = 'claude') =>
    buildAgentStartupPlan({
      agent,
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { [agent]: override },
      platform: shell === 'posix' ? 'darwin' : 'win32',
      shell
    })

  it('runs a quoted PowerShell head through the call operator and keeps the record shell-neutral', () => {
    for (const override of [quoted, "'C:\\Program Files\\Vendor\\agent.exe' --model fast"]) {
      const plan = launch('powershell', override)
      expect(plan?.launchCommand).toBe(`& ${override}`)
      expect(plan?.launchConfig.agentCommand).toBe(override)
    }
    const resume = (shell: AgentStartupShell) =>
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'abc' },
        cmdOverrides: {},
        platform: 'win32',
        shell,
        agentCommand: launch('powershell', quoted)!.launchConfig.agentCommand
      })!
    expect(resume('powershell').launchCommand).toMatch(/^& "C:\\Program Files/)
    expect(resume('powershell').launchConfig.agentCommand).toBe(quoted)
    expect(resume('cmd').launchCommand).toMatch(/^"C:\\Program Files/)
  })

  it('adds the call operator only for an explicit PowerShell shell', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { claude: quoted },
      platform: 'win32'
    })
    expect(plan?.launchCommand).toBe(quoted)
    const draft = (shell?: AgentStartupShell) =>
      buildAgentDraftLaunchPlan({
        agent: 'claude',
        draft: 'hi',
        cmdOverrides: { claude: quoted },
        platform: 'win32',
        shell
      })?.launchCommand
    expect(draft()).toMatch(/^"C:\\Program Files/)
    expect(draft('powershell')).toMatch(/^& "C:\\Program Files/)
  })

  it('leaves explicit call operators, bare heads, cmd and POSIX shells unchanged', () => {
    for (const [shell, override] of [
      ['powershell', `& ${quoted}`],
      ['powershell', 'C:\\Tools\\agent.exe --model fast'],
      ['cmd', quoted],
      ['posix', "'/opt/Vendor App/agent' --model fast"]
    ] as const) {
      expect(launch(shell, override)?.launchCommand).toBe(override)
    }
  })
})

function resolvePosixShell(name: string): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' })
  const resolved = result.status === 0 ? result.stdout.trim() : ''
  return resolved.startsWith('/') ? resolved : null
}

const livePosixShells = ['bash', 'zsh'].map((name) => ({ name, path: resolvePosixShell(name) }))

describe('withCodexStartupImageCommand clipboard marker (#103899)', () => {
  it('scopes the clipboard marker and -c hide arg for full-path PowerShell Codex launches and leaves cmd/bare codex untouched', () => {
    const exeCmd = '"C:\\Program Files\\Codex\\codex.exe" --model gpt-5'
    const wrappedExe = withCodexStartupImageCommand(exeCmd, 'powershell')
    expect(wrappedExe).toContain(
      "$orcaClip = $env:ORCA_REMOTE_VIEWER_CLIPBOARD -eq '1' -and -not (Test-Path Env:SSH_CONNECTION) -and -not (Test-Path Env:SSH_CLIENT) -and -not (Test-Path Env:SSH_TTY)"
    )
    expect(wrappedExe).toContain("$env:SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 0'")
    expect(wrappedExe).toContain(`@('-c', "shell_environment_policy.set.SSH_CONNECTION=''")`)
    expect(wrappedExe).toContain(
      'try { & "C:\\Program Files\\Codex\\codex.exe" @orcaClipArgs --model gpt-5 } finally {'
    )
    expect(wrappedExe).toContain('if ($orcaClip) { Remove-Item Env:SSH_CONNECTION -ea 0 }')
    expect(unwrapCodexStartupImageCommand(wrappedExe)).toBe(`& ${exeCmd}`)

    const cmdShim = "& 'C:\\Program Files\\Codex\\codex.cmd' --model gpt-5"
    const wrappedShim = withCodexStartupImageCommand(cmdShim, 'powershell')
    expect(wrappedShim).toContain(`@('-c', '"shell_environment_policy.set.SSH_CONNECTION=''''"')`)
    expect(wrappedShim).toContain(
      "try { & 'C:\\Program Files\\Codex\\codex.cmd' @orcaClipArgs --model gpt-5 } finally {"
    )
    expect(unwrapCodexStartupImageCommand(wrappedShim)).toBe(cmdShim)

    const sharedServer = withCodexStartupImageCommand(
      '"C:\\Program Files\\Codex\\codex.exe" agents',
      'powershell'
    )
    expect(sharedServer).toContain("$env:SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 0'")
    expect(sharedServer).not.toContain('@orcaClipArgs')
    expect(unwrapCodexStartupImageCommand(sharedServer)).toBe(
      '& "C:\\Program Files\\Codex\\codex.exe" agents'
    )

    expect(withCodexStartupImageCommand(exeCmd, 'cmd')).toBe(exeCmd)
    expect(withCodexStartupImageCommand('codex --model gpt-5', 'powershell')).toBe(
      'codex --model gpt-5'
    )
    expect(withCodexStartupImageCommand('codex --model gpt-5', 'posix')).toBe('codex --model gpt-5')
  })

  describe.each(livePosixShells)('in live $name', ({ path }) => {
    it.skipIf(!path)('scopes SSH_CONNECTION and -c hide arg for a full path with a space', () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-codex-clip-'))
      try {
        const binDir = join(root, 'Codex With Space')
        mkdirSync(binDir, { recursive: true })
        const fakeCodex = join(binDir, 'codex')
        writeFileSync(
          fakeCodex,
          [
            '#!/bin/sh',
            'printf "SSH=%s\\n" "${SSH_CONNECTION-__UNSET__}"',
            'printf "KITTY=%s\\n" "${KITTY_WINDOW_ID-__UNSET__}"',
            'for a in "$@"; do printf "ARG=%s\\n" "$a"; done'
          ].join('\n')
        )
        chmodSync(fakeCodex, 0o755)
        const rawCommand = `'${fakeCodex}' --model gpt-5 'fix it'`
        const wrapped = withCodexStartupImageCommand(rawCommand, 'posix')
        expect(unwrapCodexStartupImageCommand(wrapped)).toBe(rawCommand)

        const run = (extraEnv: Record<string, string>) =>
          execFileSync(
            path!,
            ['-c', `${wrapped}; printf "PARENT_SSH=%s\\n" "\${SSH_CONNECTION-__UNSET__}"`],
            {
              env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...extraEnv },
              encoding: 'utf8'
            }
          )
            .trim()
            .split('\n')

        const baseArgs = ['ARG=--model', 'ARG=gpt-5', 'ARG=fix it']
        const hideArgs = [
          'ARG=-c',
          "ARG=shell_environment_policy.set.SSH_CONNECTION=''",
          ...baseArgs
        ]
        for (const [env, ssh, args, parentSsh] of [
          [{ ORCA_REMOTE_VIEWER_CLIPBOARD: '1' }, '127.0.0.1 0 127.0.0.1 0', hideArgs, '__UNSET__'],
          [{}, '__UNSET__', baseArgs, '__UNSET__'],
          [
            { ORCA_REMOTE_VIEWER_CLIPBOARD: '1', SSH_CONNECTION: '10.0.0.1 54321 10.0.0.2 22' },
            '10.0.0.1 54321 10.0.0.2 22',
            baseArgs,
            '10.0.0.1 54321 10.0.0.2 22'
          ],
          [
            { ORCA_REMOTE_VIEWER_CLIPBOARD: '1', SSH_CLIENT: '10.0.0.1 54321 22' },
            '__UNSET__',
            baseArgs,
            '__UNSET__'
          ],
          [
            { ORCA_REMOTE_VIEWER_CLIPBOARD: '1', SSH_TTY: '/dev/pts/0' },
            '__UNSET__',
            baseArgs,
            '__UNSET__'
          ],
          [
            { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' },
            '127.0.0.1 0 127.0.0.1 0',
            hideArgs,
            '127.0.0.1 0 127.0.0.1 0'
          ]
        ] as const) {
          expect(run(env)).toEqual([
            `SSH=${ssh}`,
            'KITTY=__UNSET__',
            ...args,
            `PARENT_SSH=${parentSsh}`
          ])
        }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })
})
