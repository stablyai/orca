import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { buildAgentStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { buildWindowsPowerShellSpawnAttempts } from '../../providers/shell-launch/windows/shell-fallback-chain'
import { getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { getPowerShellOsc133Bootstrap } from './powershell-osc133-bootstrap'

const PROMPT =
  'L1 marker-alpha.\nL2 marker-beta with an inner "quoted words" here.\nL3 marker-gamma %PATH% & $x `b done.'

describe('PowerShell bootstrap agent wrappers', () => {
  it('hands the OMP wrapper escaped args on every launch path', () => {
    const wrapper = getPowerShellOmpShellWrapper()
    expect(wrapper).toContain('$orcaArgs = @(__OrcaEscapeNativeArgs $orcaCommand.Source $args)')
    expect(wrapper.match(/& \$orcaCommand\.Source .*@orca(Launch)?Args/g)).toHaveLength(3)
    expect(wrapper).not.toMatch(/& \$orcaCommand\.Source .*@args/)
  })

  it('defines the escaping function in the block that defines the wrappers calling it', () => {
    const bootstrap = getPowerShellOsc133Bootstrap()
    const escapeAt = bootstrap.indexOf('function Global:__OrcaEscapeNativeArgs')
    expect(escapeAt).toBeGreaterThan(-1)
    expect(bootstrap.indexOf('function Global:omp')).toBeLessThan(escapeAt)
    expect(bootstrap.indexOf('$Global:__OrcaOsc133State = @{')).toBeGreaterThan(escapeAt)
  })

  it('defines nothing per agent, so a pane that never launches one starts as before', () => {
    expect(getPowerShellOsc133Bootstrap()).not.toContain('__OrcaAgent')
  })
})

// Why native: the argv a launched agent receives is made by PowerShell, not by the generated text.
const isWindows = process.platform === 'win32'
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const pwshAvailable =
  isWindows &&
  spawnSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0

const SHELLS = [
  { name: 'Windows PowerShell', powershell: 'powershell.exe', available: isWindows },
  { name: 'pwsh', powershell: 'pwsh.exe', available: pwshAvailable }
]

// [agent, command word Orca types, args it puts before the prompt]
const ARGV_AGENTS: [TuiAgent, string, string[]][] = [
  ['gemini', 'gemini', ['--prompt-interactive']],
  ['droid', 'droid', []],
  ['opencode', 'opencode', ['--prompt']],
  ['copilot', 'copilot', ['-i']],
  ['cursor', 'cursor-agent', []],
  ['pi', 'pi', []],
  ['grok', 'grok', ['--']],
  ['devin', 'devin', ['--']],
  ['antigravity', 'agy', ['--prompt-interactive']]
]

const resolveOptions = {
  platform: 'win32' as const,
  env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  isRealExecutable: () => true,
  listDirectory: () => [],
  readAppPaths: () => []
}

/** The line the PowerShell pane types for an agent launch, as the spawn chain hands it to the shell. */
function typedLaunchLine(agent: TuiAgent, prompt: string): string {
  const plan = buildAgentStartupPlan({
    agent,
    prompt,
    cmdOverrides: {},
    platform: 'win32',
    shell: 'powershell'
  })!
  const [powershell] = buildWindowsPowerShellSpawnAttempts({
    shellPath: 'powershell.exe',
    cwd: 'C:\\repo',
    defaultCwd: 'C:\\Users\\alice',
    startupCommand: plan.launchCommand,
    launchAgent: agent,
    resolveOptions
  })
  return powershell.startupCommand ?? plan.launchCommand
}

const cleanEnv = (): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_')))

async function readRows(file: string): Promise<unknown[]> {
  return (await readFile(file, 'utf8'))
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row))
}

describe.each(SHELLS)(
  'argv agents launched from the pane under $name',
  ({ powershell, available }) => {
    it.skipIf(!available)('receive the prompt as one exact argument', async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-bootstrap-agents-'))
      try {
        const bin = join(root, 'bin')
        await mkdir(bin)
        const capture = join(root, 'capture.js')
        const out = join(root, 'argv.jsonl')
        await writeFile(
          capture,
          `require('node:fs').appendFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)) + '\\n')`
        )
        await writeFile(join(root, 'bootstrap.ps1'), getPowerShellOsc133Bootstrap())
        const lines: string[] = []
        const expected: string[][] = []
        for (const [agent, command, lead] of ARGV_AGENTS) {
          await link(process.execPath, join(bin, `${command}.exe`)).catch(() =>
            copyFile(process.execPath, join(bin, `${command}.exe`))
          )
          // Why: the stand-in is node.exe, which takes the capture script before the agent's own args.
          lines.push(
            typedLaunchLine(agent, PROMPT).replace(
              '$OrcaAgentArgs = @(',
              `$OrcaAgentArgs = @(${quotePowerShellLiteral(capture)}, `
            )
          )
          expected.push([...lead, PROMPT])
        }
        await writeFile(
          join(root, 'run.ps1'),
          [
            `$env:PATH = ${quotePowerShellLiteral(`${bin};`)} + $env:PATH`,
            '. .\\bootstrap.ps1',
            ...lines
          ].join('\n')
        )
        const result = await runProcess({
          program: powershell,
          args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'run.ps1'],
          cwd: root,
          env: cleanEnv()
        })
        expect(result.code, JSON.stringify(result)).toBe(0)
        expect(await readRows(out)).toEqual(expected)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    it.skipIf(!available)(
      "keep a user's function, report the agent's exit and name a missing agent",
      async () => {
        const root = await mkdtemp(join(tmpdir(), 'orca-bootstrap-launch-'))
        try {
          const bin = join(root, 'bin')
          await mkdir(bin)
          const capture = join(root, 'capture.js')
          const out = join(root, 'argv.jsonl')
          await writeFile(
            capture,
            `require('node:fs').appendFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.exit(7)`
          )
          await link(process.execPath, join(bin, 'gemini.exe')).catch(() =>
            copyFile(process.execPath, join(bin, 'gemini.exe'))
          )
          await writeFile(join(root, 'bootstrap.ps1'), getPowerShellOsc133Bootstrap())
          const withCapture = (line: string): string =>
            line.replace(
              '$OrcaAgentArgs = @(',
              `$OrcaAgentArgs = @(${quotePowerShellLiteral(capture)}, `
            )
          await writeFile(
            join(root, 'run.ps1'),
            [
              // Only the stand-ins and Windows itself, so an installed devin cannot answer for the missing one.
              `$env:PATH = ${quotePowerShellLiteral(`${bin};${join(systemRoot, 'System32')};${systemRoot}`)}`,
              '. .\\bootstrap.ps1',
              // Not Application: the user's own function takes the args as typed, one per parameter.
              `function opencode { 'opencode:' + $args.Count + ':' + ($args[1] -ceq ${quotePowerShellLiteral(PROMPT)}) }`,
              typedLaunchLine('opencode', PROMPT),
              // Named parameters bind as typed: -i is the switch, not a positional argument.
              `function copilot { param([switch]$i) 'copilot:' + $i + ':' + ($args[0] -ceq ${quotePowerShellLiteral(PROMPT)}) }`,
              typedLaunchLine('copilot', PROMPT),
              withCapture(typedLaunchLine('gemini', PROMPT)),
              "'status ' + $? + ' ' + $LASTEXITCODE",
              typedLaunchLine('devin', PROMPT),
              "'missing ' + $?"
            ].join('\n')
          )
          const result = await runProcess({
            program: powershell,
            args: [
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              'run.ps1'
            ],
            cwd: root,
            env: cleanEnv()
          })
          expect(result.stdout).toContain('opencode:2:True')
          expect(result.stdout).toContain('copilot:True:True')
          expect(result.stdout).toContain('status False 7')
          expect(result.stderr).toMatch(/'devin' is not recognized/)
          expect(result.stdout).toContain('missing False')
          expect(await readRows(out)).toEqual([['--prompt-interactive', PROMPT]])
        } finally {
          await rm(root, { recursive: true, force: true })
        }
      }
    )

    it.skipIf(!available)('escapes the OMP extension launch through the OMP wrapper', async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-bootstrap-omp-'))
      try {
        const bin = join(root, 'bin')
        await mkdir(bin)
        const capture = join(root, 'capture.js')
        const out = join(root, 'argv.jsonl')
        const extension = join(root, 'ext.js')
        await writeFile(extension, '')
        await writeFile(
          capture,
          `require('node:fs').appendFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)) + '\\n')`
        )
        // Why a shim: the wrapper puts --extension first, which node.exe would read as its own option.
        await writeFile(join(bin, 'omp.cmd'), `@"${process.execPath}" "${capture}" %*\r\n`)
        await writeFile(join(root, 'bootstrap.ps1'), getPowerShellOsc133Bootstrap())
        await writeFile(
          join(root, 'run.ps1'),
          [
            `$env:PATH = ${quotePowerShellLiteral(`${bin};`)} + $env:PATH`,
            '. .\\bootstrap.ps1',
            `omp launch ${quotePowerShellLiteral('a "b c" d')}`
          ].join('\n')
        )
        const result = await runProcess({
          program: powershell,
          args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'run.ps1'],
          cwd: root,
          env: { ...cleanEnv(), ORCA_OMP_STATUS_EXTENSION: extension }
        })
        expect(result.code, JSON.stringify(result)).toBe(0)
        expect(await readRows(out)).toEqual([['launch', '--extension', extension, 'a "b c" d']])
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }
)
