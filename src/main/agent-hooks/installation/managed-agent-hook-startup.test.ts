import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as Os from 'node:os'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
const detectCli = vi.hoisted(() => vi.fn())

vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir, default: { ...os, homedir: () => home.dir } }
})
vi.mock('./scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))
vi.mock('./local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: detectCli
}))

import { applyAgentStatusHooksEnabled } from './managed-agent-hook-controls'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'

const STALE_CORE_SCRIPT = [
  '@echo off',
  'if /I "%ORCA_ANTIGRAVITY_EVENT%"=="Stop" (',
  '  echo {"decision":""}',
  ') else if /I "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (',
  '  echo {"decision":"ask"}',
  ')',
  'exit /b 0',
  ''
].join('\r\n')

const STALE_PRE_TOOL_WRAPPER = [
  '@echo off',
  'set "ORCA_ANTIGRAVITY_EVENT=PreToolUse"',
  'if /I "%ORCA_ANTIGRAVITY_EVENT%"=="PreToolUse" (',
  '  echo {"decision":"ask"}',
  ')',
  'exit /b 0',
  ''
].join('\r\n')

const originalPlatform = process.platform
const hooksDir = (): string => join(home.dir, '.orca', 'agent-hooks')
const coreScriptPath = (): string => join(hooksDir(), 'antigravity-hook.cmd')
const preToolWrapperPath = (): string => join(hooksDir(), 'antigravity-pre-tool-use.cmd')
const stopWrapperPath = (): string => join(hooksDir(), 'antigravity-stop.cmd')
const antigravityConfigPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'orca-hook-startup-refresh-'))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.stubEnv('USERPROFILE', home.dir)
  vi.stubEnv('HOME', home.dir)
  vi.stubEnv('APPDATA', join(home.dir, 'AppData', 'Roaming'))
  vi.stubEnv('LOCALAPPDATA', join(home.dir, 'AppData', 'Local'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home.dir, '.claude'))
  vi.stubEnv('CODEX_HOME', join(home.dir, '.codex'))
  vi.stubEnv('JCODE_HOME', join(home.dir, '.jcode'))
  vi.stubEnv('HERMES_HOME', join(home.dir, '.hermes'))
  vi.stubEnv('GEMINI_CLI_HOME', join(home.dir, '.gemini'))
  vi.stubEnv('OPENCODE_CONFIG_DIR', join(home.dir, '.config', 'opencode'))
  mkdirSync(hooksDir(), { recursive: true })
  writeFileSync(coreScriptPath(), STALE_CORE_SCRIPT)
  writeFileSync(preToolWrapperPath(), STALE_PRE_TOOL_WRAPPER)
  detectCli.mockReset()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.unstubAllEnvs()
  rmSync(home.dir, { recursive: true, force: true })
})

describe('managed agent hook stale script refresh (#70652)', () => {
  it('refreshes stale Antigravity scripts on startup even when agent status hooks are disabled', async () => {
    reconcileStartupManagedAgentHooks({
      getSettings: () => ({ agentStatusHooksEnabled: false }),
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })

    await vi.waitFor(() => {
      expect(readFileSync(coreScriptPath(), 'utf8')).not.toContain('{"decision":"ask"}')
      expect(readFileSync(preToolWrapperPath(), 'utf8')).not.toContain('{"decision":"ask"}')
    })

    expect(existsSync(antigravityConfigPath())).toBe(false)
    expect(existsSync(stopWrapperPath())).toBe(false)
    expect(detectCli).not.toHaveBeenCalled()
  })

  it('skips refreshing stale scripts on startup when quitting', async () => {
    reconcileStartupManagedAgentHooks({
      getSettings: () => ({ agentStatusHooksEnabled: false }),
      isQuitting: () => true,
      shouldHydrateShellPath: false
    })

    await vi.dynamicImportSettled()
    expect(readFileSync(coreScriptPath(), 'utf8')).toContain('{"decision":"ask"}')
    expect(readFileSync(preToolWrapperPath(), 'utf8')).toContain('{"decision":"ask"}')
    expect(detectCli).not.toHaveBeenCalled()
  })

  it('refreshes stale scripts while keeping shared hook entries when hooks are disabled with keepSharedEntries', async () => {
    const configDir = join(home.dir, '.gemini', 'config')
    mkdirSync(configDir, { recursive: true })
    const config = JSON.stringify(
      {
        'orca-status': {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: preToolWrapperPath(), timeout: 30 }]
            }
          ]
        }
      },
      null,
      2
    )
    writeFileSync(antigravityConfigPath(), `${config}\n`)

    await applyAgentStatusHooksEnabled(
      false,
      { agentStatusHooksEnabled: false },
      { keepSharedEntries: true, agents: ['antigravity'] }
    )

    expect(readFileSync(coreScriptPath(), 'utf8')).not.toContain('{"decision":"ask"}')
    expect(readFileSync(preToolWrapperPath(), 'utf8')).not.toContain('{"decision":"ask"}')
    expect(
      JSON.parse(readFileSync(antigravityConfigPath(), 'utf8'))['orca-status'].PreToolUse
    ).toHaveLength(1)
    expect(detectCli).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')(
    'prints nothing from the refreshed PreToolUse wrapper with and without the core script',
    async () => {
      await applyAgentStatusHooksEnabled(
        false,
        { agentStatusHooksEnabled: false },
        { keepSharedEntries: true, agents: ['antigravity'] }
      )

      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
      const runPreToolUse = async () =>
        runProcess({
          program: join(systemRoot, 'System32', 'cmd.exe'),
          args: ['/d', '/v:off', '/c', '@"%ORCA_TEST_HOOK%"'],
          windowsVerbatimArguments: true,
          cwd: home.dir,
          env: {
            SystemRoot: systemRoot,
            USERPROFILE: home.dir,
            HOME: home.dir,
            APPDATA: join(home.dir, 'AppData', 'Roaming'),
            LOCALAPPDATA: join(home.dir, 'AppData', 'Local'),
            TEMP: home.dir,
            TMP: home.dir,
            ORCA_TEST_HOOK: preToolWrapperPath(),
            ORCA_AGENT_HOOK_NODE: process.execPath,
            ORCA_PANE_KEY: '',
            ORCA_AGENT_HOOK_PORT: '',
            ORCA_AGENT_HOOK_TOKEN: ''
          },
          input: '{}',
          timeoutMs: 5000,
          terminationBarrier: true
        })

      expect(await runPreToolUse()).toMatchObject({ code: 0, stdout: '', timedOut: false })

      rmSync(coreScriptPath(), { force: true })
      expect(await runPreToolUse()).toMatchObject({ code: 0, stdout: '', timedOut: false })
    }
  )
})
