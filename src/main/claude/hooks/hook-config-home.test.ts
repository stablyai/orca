import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { refuseProfileAtDefaultHome } from './claude-profile-hook-target'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  type ClaudeCompatibleHookSettings
} from './hook-settings'

afterEach(() => vi.unstubAllEnvs())

it('isolates the configured Claude home without weakening profile home protection', () => {
  const custom = join(tmpdir(), 'orca-custom-claude-config')
  const profile = join(tmpdir(), 'orca-separate-claude-profile')
  const qwen: ClaudeCompatibleHookSettings = {
    configDirName: '.qwen',
    scriptBaseName: 'qwen-code-hook',
    usesWindowsCompatLauncher: true
  }
  vi.stubEnv('CLAUDE_CONFIG_DIR', custom)
  expect(getConfigPath()).toBe(join(custom, 'settings.json'))
  expect(getConfigPath(CLAUDE_HOOK_SETTINGS, profile)).toBe(join(profile, 'settings.json'))
  expect(getConfigPath(qwen)).toBe(join(homedir(), '.qwen', 'settings.json'))
  const service = { agent: 'claude' as const, settings: CLAUDE_HOOK_SETTINGS }
  expect(refuseProfileAtDefaultHome(service, custom)?.state).toBe('error')
  expect(refuseProfileAtDefaultHome(service, join(homedir(), '.claude'))?.state).toBe('error')
  expect(refuseProfileAtDefaultHome(service, profile)).toBeNull()
})
