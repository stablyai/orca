import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as pty from 'node-pty'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  fishRequirementViolation,
  resolveFishBinary
} from '#shared/shell/testing/fish-binary-requirement'
import {
  buildFishVendorConfWrapperFile,
  getFishVendorConfSnippet,
  getFishXdgDataDirsLaunchEnv
} from './fish-xdg-data-dirs-handoff'
import { ORCA_CLI_FISH_PATH_RESTORE } from '#shared/shell/launch/orca-cli-shell-path'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from './posix-shell-startup-command'
import { getFishShellReadyInitCommand } from './shell-templates'

const fishLookup = resolveFishBinary(3)
const PROMPT_SENTINEL = '@@ORCA-FISH-PROMPT@@'

function quoteFish(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

function parseProbe(resultPath: string): Record<string, string> {
  if (!existsSync(resultPath)) {
    return {}
  }
  const values: Record<string, string> = {}
  for (const line of readFileSync(resultPath, 'utf8').split('\n')) {
    const match = /^(\w+)=<(.*)>$/.exec(line.trim())
    if (match) {
      values[match[1]] = match[2]
    }
  }
  return values
}

async function runFishPty(options: {
  fishPath: string
  args: string[]
  env: Record<string, string>
  commands?: readonly string[]
  resultPath: string
  timeoutMs?: number
}): Promise<{ output: string; values: Record<string, string> }> {
  const timeoutMs = options.timeoutMs ?? 20_000
  const proc = pty.spawn(options.fishPath, options.args, {
    name: 'dumb',
    cols: 200,
    rows: 40,
    cwd: dirname(options.resultPath),
    env: options.env
  })

  let output = ''
  let resolveReady: (() => void) | undefined
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve
  })
  proc.onData((chunk) => {
    output += chunk
    if (resolveReady && output.includes(PROMPT_SENTINEL)) {
      resolveReady()
      resolveReady = undefined
    }
  })

  const exited = new Promise<void>((resolve) => {
    proc.onExit(() => resolve())
  })

  let timer: ReturnType<typeof setTimeout> | null = null
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out waiting for fish PTY:\n${output}`)),
      timeoutMs
    )
  })

  try {
    await Promise.race([ready, exited, timedOut])
    const line = options.commands?.length ? `${options.commands.join('; ')}; exit` : 'exit'
    proc.write(`${line}\r`)
    await Promise.race([exited, timedOut])
    return { output, values: parseProbe(options.resultPath) }
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
    try {
      proc.kill()
    } catch {
      // Already exited normally.
    }
  }
}

function makeStubOrca(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const binPath = join(dir, 'orca')
  writeFileSync(binPath, '#!/bin/sh\necho stub\n')
  chmodSync(binPath, 0o755)
  return binPath
}

describe('fish CLI PATH restore', () => {
  it('satisfies ORCA_REQUIRE_FISH when set', () => {
    expect(fishRequirementViolation(fishLookup)).toBeNull()
  })

  it('restores ORCA_HEAVY_COMMAND_BIN ahead of ORCA_CLI_BIN_DIR without fish_add_path', () => {
    expect(ORCA_CLI_FISH_PATH_RESTORE).toContain(
      'if set -q ORCA_HEAVY_COMMAND_BIN; and test -n "$ORCA_HEAVY_COMMAND_BIN"'
    )
    expect(ORCA_CLI_FISH_PATH_RESTORE).toContain(
      'set -gx PATH "$ORCA_HEAVY_COMMAND_BIN" $_orca_heavy_rest'
    )
    expect(ORCA_CLI_FISH_PATH_RESTORE).not.toContain('fish_add_path')
    expect(ORCA_CLI_FISH_PATH_RESTORE.indexOf('ORCA_CLI_BIN_DIR')).toBeLessThan(
      ORCA_CLI_FISH_PATH_RESTORE.indexOf('ORCA_HEAVY_COMMAND_BIN')
    )
    expect(getFishVendorConfSnippet()).toContain('ORCA_HEAVY_COMMAND_BIN')
    expect(getFishShellReadyInitCommand('\\x1b]777;orca-shell-ready\\x07', true, true)).toContain(
      'ORCA_HEAVY_COMMAND_BIN'
    )
  })

  describe.skipIf(!fishLookup.available)('live fish PTY', { timeout: 60_000 }, () => {
    // Resolve to an absolute path because the PTY runs with a minimal PATH.
    const fishPath = fishLookup.available
      ? spawnSync('sh', ['-c', 'command -v -- "$1"', '_', fishLookup.path], {
          encoding: 'utf8'
        }).stdout.trim() || fishLookup.path
      : ''
    let root = ''
    let wrapperRoot = ''
    let orcaCliBinDir = ''
    let orcaCliBin = ''
    let shadowBinDir = ''
    let managedAgentDirA = ''
    let managedAgentDirB = ''

    beforeAll(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-fish-cli-path-')))
      wrapperRoot = join(root, 'wrappers')
      const [snippetPath, snippetContent] = buildFishVendorConfWrapperFile(wrapperRoot)
      mkdirSync(dirname(snippetPath), { recursive: true })
      writeFileSync(snippetPath, snippetContent, 'utf8')

      orcaCliBinDir = join(root, 'orca-cli-bin')
      orcaCliBin = makeStubOrca(orcaCliBinDir)
      shadowBinDir = join(root, 'shadow-bin')
      makeStubOrca(shadowBinDir)
      managedAgentDirA = join(root, 'managed-agents-a')
      managedAgentDirB = join(root, 'managed-agents-b')
      mkdirSync(managedAgentDirA, { recursive: true })
      mkdirSync(managedAgentDirB, { recursive: true })
    })

    afterAll(() => {
      if (root) {
        rmSync(root, { recursive: true, force: true })
      }
    })

    function setupFishCase(name: string, configFishBody: string) {
      const caseDir = join(root, name)
      const configHome = join(caseDir, 'config')
      const dataHome = join(caseDir, 'data')
      mkdirSync(join(configHome, 'fish'), { recursive: true })
      mkdirSync(dataHome, { recursive: true })
      writeFileSync(
        join(configHome, 'fish', 'config.fish'),
        [
          'set -g fish_greeting ""',
          `function fish_prompt; printf '${PROMPT_SENTINEL} '; end`,
          'function fish_right_prompt; end',
          configFishBody
        ].join('\n'),
        'utf8'
      )
      return {
        caseDir,
        resultPath: join(caseDir, 'probe.txt'),
        baseEnv: {
          HOME: caseDir,
          XDG_CONFIG_HOME: configHome,
          XDG_DATA_HOME: dataHome,
          TERM: 'dumb',
          PATH: `${orcaCliBinDir}:/usr/bin:/bin`
        }
      }
    }

    function probeCommands(resultPath: string): string[] {
      const target = quoteFish(resultPath)
      return [
        `begin; printf 'ORCA=<%s>\\n' (command -v orca); printf 'USER_PATHS=<%s>\\n' (string join ':' -- $fish_user_paths); printf 'PATH=<%s>\\n' (string join ':' -- $PATH); end > ${target}`
      ]
    }

    it('restores ORCA_CLI_BIN_DIR ahead of config.fish fish_add_path without modifying $fish_user_paths', async () => {
      const { baseEnv, resultPath } = setupFishCase(
        'vendor-restore',
        `fish_add_path ${quoteFish(shadowBinDir)}`
      )
      const { values } = await runFishPty({
        fishPath,
        args: ['-l', '-i'],
        env: {
          ...baseEnv,
          PATH: `${baseEnv.PATH}:${managedAgentDirA}`,
          ...getFishXdgDataDirsLaunchEnv(wrapperRoot, undefined),
          ORCA_CLI_BIN_DIR: orcaCliBinDir,
          ORCA_MANAGED_AGENT_PATH: `${managedAgentDirA}:${managedAgentDirB}`
        },
        commands: probeCommands(resultPath),
        resultPath
      })

      expect(values.ORCA).toBe(orcaCliBin)
      expect(values.USER_PATHS).toBe(shadowBinDir)
      const pathEntries = (values.PATH ?? '').split(':')
      expect(pathEntries[0]).toBe(orcaCliBinDir)
      expect(pathEntries.filter((entry) => entry === orcaCliBinDir)).toHaveLength(1)
      expect(pathEntries.filter((entry) => entry === managedAgentDirA)).toHaveLength(1)
      expect(pathEntries.filter((entry) => entry === managedAgentDirB)).toHaveLength(1)
      expect(pathEntries.at(-1)).toBe(managedAgentDirB)
    })

    it('restores ORCA_HEAVY_COMMAND_BIN ahead of config.fish fish_add_path and ORCA_CLI_BIN_DIR', async () => {
      const heavyBinDir = join(root, 'heavy-command-shims')
      mkdirSync(heavyBinDir, { recursive: true })
      const { baseEnv, resultPath } = setupFishCase(
        'vendor-heavy-restore',
        `fish_add_path ${quoteFish(shadowBinDir)}`
      )
      const { values } = await runFishPty({
        fishPath,
        args: ['-l', '-i'],
        env: {
          ...baseEnv,
          PATH: `${heavyBinDir}:${baseEnv.PATH}`,
          ...getFishXdgDataDirsLaunchEnv(wrapperRoot, undefined),
          ORCA_CLI_BIN_DIR: orcaCliBinDir,
          ORCA_HEAVY_COMMAND_BIN: heavyBinDir
        },
        commands: probeCommands(resultPath),
        resultPath
      })

      expect(values.ORCA).toBe(orcaCliBin)
      expect(values.USER_PATHS).toBe(shadowBinDir)
      const pathEntries = (values.PATH ?? '').split(':')
      expect(pathEntries[0]).toBe(heavyBinDir)
      expect(pathEntries[1]).toBe(orcaCliBinDir)
      expect(pathEntries.filter((entry) => entry === heavyBinDir)).toHaveLength(1)
    })

    it('leaves PATH and $fish_user_paths unchanged when ORCA_CLI_BIN_DIR is unset or empty', async () => {
      const customUserPath = join(root, 'custom-user-path')
      mkdirSync(customUserPath, { recursive: true })
      const configBody = [
        `set -U fish_user_paths ${quoteFish(customUserPath)}`,
        `set -gx PATH ${quoteFish(shadowBinDir)} $PATH`
      ].join('\n')

      const baseline = setupFishCase('unset-baseline', configBody)
      const baselineRun = await runFishPty({
        fishPath,
        args: ['-l', '-i'],
        env: baseline.baseEnv,
        commands: probeCommands(baseline.resultPath),
        resultPath: baseline.resultPath
      })

      const variants: { name: string; extra: Record<string, string> }[] = [
        { name: 'unset-with-handoff', extra: {} },
        { name: 'empty-with-handoff', extra: { ORCA_CLI_BIN_DIR: '' } }
      ]
      for (const variant of variants) {
        const testCase = setupFishCase(variant.name, configBody)
        const run = await runFishPty({
          fishPath,
          args: ['-l', '-i'],
          env: {
            ...testCase.baseEnv,
            ...getFishXdgDataDirsLaunchEnv(wrapperRoot, undefined),
            ...variant.extra
          },
          commands: probeCommands(testCase.resultPath),
          resultPath: testCase.resultPath
        })
        expect(run.values.ORCA).toBe(join(shadowBinDir, 'orca'))
        expect(run.values.PATH).toBe(baselineRun.values.PATH)
        expect(run.values.USER_PATHS).toBe(customUserPath)
      }
    })

    it('restores ORCA_CLI_BIN_DIR in ready/startup-command fish tabs before running the startup command', async () => {
      const { baseEnv, resultPath } = setupFishCase(
        'ready-startup',
        `fish_add_path ${quoteFish(shadowBinDir)}`
      )
      const target = quoteFish(resultPath)
      const startupCommand = `begin; printf 'ORCA=<%s>\\n' (command -v orca); printf 'USER_PATHS=<%s>\\n' (string join ':' -- $fish_user_paths); end > ${target}`

      const { values } = await runFishPty({
        fishPath,
        args: [
          '-l',
          '-i',
          '-C',
          getFishShellReadyInitCommand('\\x1b]777;orca-shell-ready\\x07', true, true)
        ],
        env: {
          ...baseEnv,
          ORCA_CLI_BIN_DIR: orcaCliBinDir,
          [POSIX_SHELL_STARTUP_COMMAND_ENV]: startupCommand
        },
        resultPath
      })

      expect(values.ORCA).toBe(orcaCliBin)
      expect(values.USER_PATHS).toBe(shadowBinDir)
    })

    it('keeps PATH restoration inside the interactive fish_prompt hook so fish -c is unaffected', () => {
      const { baseEnv } = setupFishCase(
        'non-interactive-c',
        `fish_add_path ${quoteFish(shadowBinDir)}`
      )
      const result = spawnSync(fishPath, ['-c', 'command -v orca'], {
        env: {
          ...baseEnv,
          ...getFishXdgDataDirsLaunchEnv(wrapperRoot, undefined),
          ORCA_CLI_BIN_DIR: orcaCliBinDir
        },
        encoding: 'utf8'
      })
      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe(join(shadowBinDir, 'orca'))
    })
  })
})
