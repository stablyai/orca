import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { refuseProfileAtDefaultHome } from './claude-profile-hook-target'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getRemoteConfigPath,
  OPENCLAUDE_HOOK_SETTINGS
} from './hook-settings'
import { QWEN_CODE_HOOK_SETTINGS } from '../../qwen-code/hook-service'

const home = homedir()

afterEach(() => vi.unstubAllEnvs())

describe('Claude hook default config directory resolution', () => {
  it('isolates CLAUDE_CONFIG_DIR without leaking to profiles, other agents, or remote paths', () => {
    const custom = join(tmpdir(), 'orca-custom-claude-config')
    const profile = join(tmpdir(), 'orca-separate-claude-profile')
    vi.stubEnv('QWEN_HOME', '')
    vi.stubEnv('CLAUDE_CONFIG_DIR', `  ${custom}  `)

    expect(getConfigPath()).toBe(join(custom, 'settings.json'))
    expect(getConfigPath(CLAUDE_HOOK_SETTINGS, profile)).toBe(join(profile, 'settings.json'))
    expect(getConfigPath(OPENCLAUDE_HOOK_SETTINGS)).toBe(join(home, '.openclaude', 'settings.json'))
    expect(getConfigPath(QWEN_CODE_HOOK_SETTINGS)).toBe(join(home, '.qwen', 'settings.json'))
    expect(getRemoteConfigPath('/remote/user')).toBe('/remote/user/.claude/settings.json')

    const service = { agent: 'claude' as const, settings: CLAUDE_HOOK_SETTINGS }
    expect(refuseProfileAtDefaultHome(service, custom)?.state).toBe('error')
    expect(refuseProfileAtDefaultHome(service, join(home, '.claude'))?.state).toBe('error')
    expect(refuseProfileAtDefaultHome(service, profile)).toBeNull()
  })
})
