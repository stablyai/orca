import { existsSync } from 'node:fs'
import { copyFile, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../agent-hook-listener/providers/claude/claude-hook-plugin'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { createSequencedSetupAgentCommands } from './setup-agent-sequencing'
import {
  resolveSetupRunnerCommand,
  WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE
} from './setup-runner-command'

const ARGV_PROMPTS = [
  'say "hello there" now\n$HOME `b "" C:\\dir\\" end \\',
  'rename "foo" to "bar" everywhere'
]

// Go and older Bun executables split their command line by this API's rule, which ends a quoted section at `""`.
const COMMAND_LINE_TO_ARGV_PROGRAM = `
using System;
using System.IO;
using System.Runtime.InteropServices;
class Program {
  [DllImport("kernel32.dll")] static extern IntPtr GetCommandLineW();
  [DllImport("shell32.dll")] static extern IntPtr CommandLineToArgvW(IntPtr line, out int count);
  static void Main() {
    int count;
    IntPtr argv = CommandLineToArgvW(GetCommandLineW(), out count);
    string[] args = new string[count - 1];
    for (int i = 1; i < count; i++)
      args[i - 1] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
    File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "argv.txt"), string.Join("\\0", args));
  }
}`

async function compileCommandLineToArgvProgram(root: string, executable: string): Promise<void> {
  const source = join(root, 'program.cs')
  await writeFile(source, COMMAND_LINE_TO_ARGV_PROGRAM)
  const [path, output] = [source, executable].map(quotePowerShellLiteral)
  const result = await runProcess({
    program: 'powershell.exe',
    args: [
      '-NoProfile',
      '-Command',
      `Add-Type -Path ${path} -OutputAssembly ${output} -OutputType ConsoleApplication`
    ],
    cwd: root
  })
  expect(result.code, JSON.stringify(result)).toBe(0)
}

// Why native: the gate always runs Windows PowerShell 5.1, whose argv marshalling is what splits the prompt.
it.skipIf(process.platform !== 'win32').each([
  ['claude', 'claude', '--', 'node'],
  ['omp', 'omp', '--', 'node'],
  ['gemini', 'gemini', '--prompt-interactive', 'node'],
  ['antigravity', 'agy', '--prompt-interactive', 'CommandLineToArgvW']
] as const)(
  'delivers prompts with embedded quotes to %s once setup finishes',
  async (agent, command, marker, parser) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-setup-gate-'))
    try {
      const executable = join(root, `${command}.exe`)
      const leadingArgs: string[] = []
      if (parser === 'node') {
        await link(process.execPath, executable).catch(() => copyFile(process.execPath, executable))
        const capture = join(root, 'argv.js')
        await writeFile(
          capture,
          `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'argv.txt'))}, process.argv.slice(2).join('\\0'))`
        )
        leadingArgs.push(capture)
      } else {
        await compileCommandLineToArgvProgram(root, executable)
      }
      await writeFile(join(root, 'setup.cmd'), '@exit /b 0\r\n')
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
      )
      const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
      for (const prompt of ARGV_PROMPTS) {
        const sequenced = createSequencedSetupAgentCommands({
          runnerScriptPath: join(root, 'setup.cmd'),
          startupCommand: `${command} ${[...leadingArgs, marker, prompt].map(quotePowerShellLiteral).join(' ')}`,
          launchAgent: agent,
          platform: 'windows'
        })
        const gateEnv = {
          ...env,
          ...sequenced.startupEnv,
          [pathKey]: `${root};${env[pathKey] ?? ''}`,
          [CLAUDE_HOOK_PLUGIN_DIR_ENV]: join(root, 'plugin')
        }
        for (const line of [sequenced.setupCommand, sequenced.startupCommand]) {
          const [program, ...args] = line.split(' ')
          const result = await runProcess({ program, args, cwd: root, env: gateEnv })
          expect(result.code, JSON.stringify(result)).toBe(0)
        }
        const argv = (await readFile(join(root, 'argv.txt'), 'utf8')).split('\0')
        expect(argv).toEqual([marker, prompt])
      }
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
)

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
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
)

// A night asleep used up the 2-hour wait, so the person's task silently never ran.
it.skipIf(process.platform === 'win32')(
  'starts the agent once when Setup finishes after a sleep longer than the wait',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-setup-sleep-'))
    try {
      await writeFile(join(root, 'setup.sh'), 'exit 0\n')
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath: join(root, 'setup.sh'),
        startupCommand: 'echo agent started',
        platform: 'posix'
      })
      // Bash keeps its clock in SECONDS: the first pass sleeps past the limit, Setup ends during the second.
      const sleep = `sleep() { if [ -z "$woke" ]; then woke=1; SECONDS=$((SECONDS + 30000)); else ${sequenced.setupCommand}; fi; }`
      const result = await runProcess({
        program: 'bash',
        args: ['-c', `${sleep}; eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"`],
        cwd: root,
        env: { ...process.env, ...sequenced.setupEnv, ...sequenced.startupEnv }
      })
      expect(result).toMatchObject({ code: 0, stdout: 'agent started\n' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
