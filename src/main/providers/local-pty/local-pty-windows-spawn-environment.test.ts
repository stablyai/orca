import { expect, it } from 'vitest'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import { finalizeWindowsLocalPtySpawnEnvironment } from './local-pty-windows-spawn-environment'
import { finalizeLocalPtySpawnEnvironment } from './local-pty-finalize-environment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'

function finalize(env: Record<string, string>): Record<string, string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a PowerShell pane without CODEX_HOME reads only shellPath from the plan.
  const plan = { shellPath: 'C:\\Windows\\System32\\powershell.exe' } as LocalPtyLaunchPlan
  finalizeWindowsLocalPtySpawnEnvironment({ spawn: { cols: 80, rows: 24 }, plan, env })
  return env
}

it('exports the pane handle and its runtime source to child WSL tools (#49580)', () => {
  const env = finalize({
    ORCA_TERMINAL_HANDLE: 'term_a',
    ORCA_RUNTIME_SOURCE_ID: 'install-1',
    ORCA_RUNTIME_SOURCE_INCARNATION: 'runtime-1',
    WSLENV: 'FOO/u'
  })

  expect(env.WSLENV?.split(':')).toEqual([
    'FOO/u',
    'ORCA_TERMINAL_HANDLE/u',
    'ORCA_RUNTIME_SOURCE_ID/u',
    'ORCA_RUNTIME_SOURCE_INCARNATION/u'
  ])
})

it('forwards caller history into WSL with workspace history disabled', () => {
  const cwd = '/home/user'
  const plan: LocalPtyLaunchPlan = {
    startupAgentRecognition: null,
    defaultCwd: cwd,
    cwd,
    wslInfo: { distro: 'Ubuntu', linuxPath: cwd },
    worktreeWslContext: undefined,
    preferredWslContext: undefined,
    launchWslContext: undefined,
    shellPath: 'wsl.exe',
    shellArgs: [],
    effectiveCwd: cwd,
    validationCwd: cwd,
    startupCommandDeliveredInShellArgs: false,
    windowsFallbackAttempts: [],
    shellReadyLaunch: null,
    getFallbackShellReadyConfig: undefined,
    primaryPreLaunchEnv: {},
    isWslShell: true,
    launchWslDistro: 'Ubuntu'
  }
  const env = { HISTFILE: '/home/user/custom_history', fish_history: 'mine', WSLENV: '' }

  const history = finalizeLocalPtySpawnEnvironment({
    spawn: {
      cols: 80,
      rows: 24,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      historyIsolationEnabled: false
    },
    getOptions: () => ({ isHistoryEnabled: () => true }),
    plan,
    env
  })

  expect(history).toBeNull()
  expect(env.HISTFILE).toBe('/home/user/custom_history')
  expect(env.fish_history).toBe('mine')
  expect(env.WSLENV.split(':')).toEqual(expect.arrayContaining(['HISTFILE', 'fish_history']))
})
