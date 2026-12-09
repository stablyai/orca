import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { buildAgentStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { getPowerShellOmpShellWrapper } from './omp-shell-wrapper'
import { getPowerShellOsc133Bootstrap } from './powershell-osc133-bootstrap'

const PROMPT =
  'L1 marker-alpha.\nL2 marker-beta with an inner "quoted words" here.\nL3 marker-gamma %PATH% & done.'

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
    expect(escapeAt).toBeLessThan(bootstrap.indexOf('function Global:__OrcaAgent'))
    expect(bootstrap.indexOf('function Global:omp')).toBeLessThan(escapeAt)
    expect(bootstrap.indexOf('$Global:__OrcaOsc133State = @{')).toBeGreaterThan(escapeAt)
  })
})

// Why native: the argv a launched agent receives is made by PowerShell, not by the generated text.
const isWindows = process.platform === 'win32'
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
  ['omp', 'omp', ['--config']]
]

describe.each(SHELLS)(
  'argv agents launched from the bootstrap under $name',
  ({ powershell, available }) => {
    it.skipIf(!available)('receive the prompt as one exact argument', async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-bootstrap-agents-'))
      try {
        const bin = join(root, 'bin')
        await mkdir(bin)
        const capture = join(root, 'capture.js')
        const out = join(root, 'argv.jsonl')
        const freshConfig = join(root, 'fresh.yml')
        await writeFile(freshConfig, '')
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
          const line = buildAgentStartupPlan({
            agent,
            prompt: PROMPT,
            cmdOverrides: {},
            platform: 'win32',
            shell: 'powershell'
          })?.launchCommand
          // Why: the stand-in is node.exe, which takes the capture script before the agent's own args.
          lines.push(line!.replace(`${command} `, `${command} ${quotePowerShellLiteral(capture)} `))
          expected.push(agent === 'omp' ? [...lead, freshConfig, PROMPT] : [...lead, PROMPT])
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
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
            ),
            ORCA_OMP_FRESH_CONFIG: freshConfig
          }
        })
        expect(result.code, JSON.stringify(result)).toBe(0)
        const argv = (await readFile(out, 'utf8'))
          .trim()
          .split('\n')
          .map((row) => JSON.parse(row))
        expect(argv).toEqual(expected)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    it.skipIf(!available)(
      'escapes the OMP extension launch and leaves a missing agent unrecognized',
      async () => {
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
              `omp launch ${quotePowerShellLiteral('a "b c" d')}`,
              'devin x'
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
            env: {
              ...Object.fromEntries(
                Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
              ),
              ORCA_OMP_STATUS_EXTENSION: extension
            }
          })
          expect(result.stderr).toMatch(/'devin' is not recognized/)
          const argv = (await readFile(out, 'utf8'))
            .trim()
            .split('\n')
            .map((row) => JSON.parse(row))
          expect(argv).toEqual([['launch', '--extension', extension, 'a "b c" d']])
        } finally {
          await rm(root, { recursive: true, force: true })
        }
      }
    )
  }
)
