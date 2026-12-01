import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { refuseProfileAtDefaultHome } from './claude-profile-hook-target'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getRemoteConfigPath,
  OPENCLAUDE_HOOK_SETTINGS,
  type ClaudeCompatibleHookSettings
} from './hook-settings'

const home = homedir()
const defaultClaudeSettings = join(home, '.claude', 'settings.json')
const qwenSettings: ClaudeCompatibleHookSettings = {
  configDirName: '.qwen',
  scriptBaseName: 'qwen-code-hook',
  usesWindowsCompatLauncher: true
}

afterEach(() => vi.unstubAllEnvs())

describe('Claude hook default config directory resolution', () => {
  it('isolates CLAUDE_CONFIG_DIR without leaking to profiles, other agents, or remote paths', () => {
    const custom = join(tmpdir(), 'orca-custom-claude-config')
    const profile = join(tmpdir(), 'orca-separate-claude-profile')
    vi.stubEnv('CLAUDE_CONFIG_DIR', `  ${custom}  `)

    expect(getConfigPath()).toBe(join(custom, 'settings.json'))
    expect(getConfigPath(CLAUDE_HOOK_SETTINGS, profile)).toBe(join(profile, 'settings.json'))
    expect(getConfigPath(OPENCLAUDE_HOOK_SETTINGS)).toBe(join(home, '.openclaude', 'settings.json'))
    expect(getConfigPath(qwenSettings)).toBe(join(home, '.qwen', 'settings.json'))
    expect(getRemoteConfigPath('/remote/user')).toBe('/remote/user/.claude/settings.json')

    const service = { agent: 'claude' as const, settings: CLAUDE_HOOK_SETTINGS }
    expect(refuseProfileAtDefaultHome(service, custom)?.state).toBe('error')
    expect(refuseProfileAtDefaultHome(service, join(home, '.claude'))?.state).toBe('error')
    expect(refuseProfileAtDefaultHome(service, profile)).toBeNull()
  })

  it('expands leading tilde and rejects empty, whitespace, or relative overrides', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '~/.claude-orca')
    expect(getConfigPath()).toBe(join(home, '.claude-orca', 'settings.json'))

    for (const invalid of ['', '   ', './relative-claude', 'relative-claude']) {
      vi.stubEnv('CLAUDE_CONFIG_DIR', invalid)
      expect(getConfigPath()).toBe(defaultClaudeSettings)
    }
  })

  it('ignores Orca-injected profile dirs and restores the saved user dir', () => {
    const injected = join(tmpdir(), 'orca-injected-profile')
    const userDir = join(tmpdir(), 'orca-user-claude-dir')

    vi.stubEnv('CLAUDE_CONFIG_DIR', injected)
    vi.stubEnv(CLAUDE_INJECTED_CONFIG_DIR_ENV, injected)
    vi.stubEnv(CLAUDE_USER_CONFIG_DIR_ENV, '')
    expect(getConfigPath()).toBe(defaultClaudeSettings)

    vi.stubEnv(CLAUDE_USER_CONFIG_DIR_ENV, userDir)
    expect(getConfigPath()).toBe(join(userDir, 'settings.json'))
  })
})
