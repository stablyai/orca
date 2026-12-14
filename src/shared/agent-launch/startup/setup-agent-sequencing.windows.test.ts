import { existsSync } from 'node:fs'
import { copyFile, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { getPowerShellAgentWrappers } from '../../shell/launch/agents/powershell-agent-wrappers'
import { getPowerShellGateAgentAliases } from '../../shell/launch/agents/powershell-argv-agent-escaping'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import {
  createSequencedSetupAgentCommands,
  SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV
} from './setup-agent-sequencing'
import {
  resolveSetupRunnerCommand,
  WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE
} from './setup-runner-command'

it('defines the agent wrappers and aliases in the Windows gate before running the startup command', () => {
  const sequenced = createSequencedSetupAgentCommands({
    runnerScriptPath: `C:\\${'worktree-dir\\'.repeat(18)}orca\\setup-runner.cmd`,
    startupCommand: 'claude',
    platform: 'windows'
  })
  // Longer gates are typed into the pane instead of passed in shell argv (shell-args.ts).
  expect(sequenced.startupCommand.length).toBeLessThanOrEqual(6000)
  expect(sequenced.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]).toBe(
    `${getPowerShellAgentWrappers()}\n${getPowerShellGateAgentAliases()}`
  )
  const gate = Buffer.from(sequenced.startupCommand.split(' ').at(-1) ?? '', 'base64').toString(
    'utf16le'
  )
  expect(gate).toMatch(
    /Invoke-Expression \$wrappers; Remove-Item Env:ORCA_SEQUENCED_STARTUP_SCRIPT .*Invoke-Expression \$startup/s
  )
})

// Why native: the gate always runs Windows PowerShell 5.1, whose argv marshalling is what splits the prompt.
it.skipIf(process.platform !== 'win32').each<[string, string[]]>([
  ['claude', []],
  ['gemini', ['--prompt-interactive']],
  ['droid', []]
])(
  'delivers a prompt with embedded quotes to %s once setup finishes',
  async (agent, leadingArgs) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-setup-gate-'))
    try {
      const executable = join(root, `${agent}.exe`)
      await link(process.execPath, executable).catch(() => copyFile(process.execPath, executable))
      const capture = join(root, 'argv.js')
      await writeFile(
        capture,
        `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'argv.json'))}, JSON.stringify(process.argv.slice(2)))`
      )
      await writeFile(join(root, 'setup.cmd'), '@exit /b 0\r\n')
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath: join(root, 'setup.cmd'),
        startupCommand: [agent, capture, ...leadingArgs, 'say "hello there" now']
          .map((part, index) => (index === 0 ? part : quotePowerShellLiteral(part)))
          .join(' '),
        platform: 'windows'
      })
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
      )
      const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
      Object.assign(env, sequenced.startupEnv, {
        [pathKey]: `${root};${env[pathKey] ?? ''}`,
        [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'plugin')
      })
      for (const command of [sequenced.setupCommand, sequenced.startupCommand]) {
        const [program, ...args] = command.split(' ')
        const result = await runProcess({ program, args, cwd: root, env })
        expect(result.code, JSON.stringify(result)).toBe(0)
      }
      expect(JSON.parse(await readFile(join(root, 'argv.json'), 'utf8'))).toEqual([
        ...leadingArgs,
        'say "hello there" now'
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('runs plain Windows batch setup runners directly from Git Bash without PowerShell -EncodedCommand', () => {
  const gitBash = { family: 'posix' as const, executable: 'C:\\Program Files\\Git\\bin\\bash.exe' }
  const plain = resolveSetupRunnerCommand(
    'C:\\Users\\First Last\\repo\\.git\\worktrees\\feat\\orca\\setup-runner.cmd',
    'windows',
    gitBash
  )
  expect(plain.command).toContain('cmd.exe /d /c ')
  expect(plain.command).not.toMatch(/powershell|-EncodedCommand/i)

  const hostile = resolveSetupRunnerCommand(
    'C:\\Users\\a&b\\repo\\orca\\setup-runner.cmd',
    'windows',
    gitBash
  )
  expect(hostile.command).toMatch(/powershell\.exe.*-EncodedCommand/i)
})

// Why native: MSYS2 path conversion and cmd.exe quote handling only happen in real Git Bash on Windows.
it.skipIf(process.platform !== 'win32')(
  'executes a spaced Windows batch setup runner directly via Git Bash and restores MSYS env',
  async () => {
    const gitBashPath = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
    ].find((candidate) => existsSync(candidate))
    if (!gitBashPath) {
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca git bash setup '))
    try {
      const marker = join(root, 'ran.txt')
      const runner = join(root, 'setup-runner.cmd')
      await writeFile(
        runner,
        `@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n${WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE}echo [%MSYS_NO_PATHCONV%][%MSYS2_ARG_CONV_EXCL%][%ORCA_MSYS_RESTORE%]>"${marker}"\r\n@exit /b 0\r\n`
      )
      const resolution = resolveSetupRunnerCommand(runner, 'windows', {
        family: 'posix',
        executable: gitBashPath
      })
      const baseEnv = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            key !== 'MSYS_NO_PATHCONV' &&
            key !== 'MSYS2_ARG_CONV_EXCL' &&
            !key.startsWith('ORCA_MSYS') &&
            !key.startsWith('ORCA_ORIG_MSYS')
        )
      )
      const unsetResult = await runProcess({
        program: gitBashPath,
        args: ['-lc', resolution.command],
        cwd: root,
        env: baseEnv
      })
      expect(unsetResult.code, JSON.stringify(unsetResult)).toBe(0)
      expect((await readFile(marker, 'utf8')).trim()).toBe('[][][]')

      const presetResult = await runProcess({
        program: gitBashPath,
        args: ['-lc', resolution.command],
        cwd: root,
        env: { ...baseEnv, MSYS_NO_PATHCONV: '0', MSYS2_ARG_CONV_EXCL: '/foo;/bar' }
      })
      expect(presetResult.code, JSON.stringify(presetResult)).toBe(0)
      expect((await readFile(marker, 'utf8')).trim()).toBe('[0][/foo;/bar][]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
