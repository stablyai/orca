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
  OPENCLAUDE_HOOK_SETTINGS
} from './hook-settings'
import { CODEBUDDY_CN_HOOK_SETTINGS, codebuddyCnHookService } from '../../codebuddy/hook-service'
import { QWEN_CODE_HOOK_SETTINGS } from '../../qwen-code/hook-service'

const home = homedir()
const defaultClaudeSettings = join(home, '.claude', 'settings.json')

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

  it('follows an absolute or tilde QWEN_HOME and leaves empty or relative values on ~/.qwen', () => {
    const custom = join(tmpdir(), 'orca-qwen-home')
    const explicit = join(tmpdir(), 'explicit-qwen')
    vi.stubEnv('QWEN_HOME', custom)
    vi.stubEnv('QWEN_CONFIG_DIR', join(tmpdir(), 'orca-qwen-config'))
    vi.stubEnv('QWEN_CLI_HOME', join(tmpdir(), 'orca-qwen-cli-home'))
    expect(getConfigPath(QWEN_CODE_HOOK_SETTINGS)).toBe(join(custom, 'settings.json'))
    expect(getConfigPath(QWEN_CODE_HOOK_SETTINGS, explicit)).toBe(join(explicit, 'settings.json'))

    vi.stubEnv('QWEN_HOME', '~/.qwen-tilde')
    expect(getConfigPath(QWEN_CODE_HOOK_SETTINGS)).toBe(join(home, '.qwen-tilde', 'settings.json'))

    for (const invalid of ['', '   ', './relative-qwen', 'relative-qwen']) {
      vi.stubEnv('QWEN_HOME', invalid)
      expect(getConfigPath(QWEN_CODE_HOOK_SETTINGS)).toBe(join(home, '.qwen', 'settings.json'))
    }
  })

  it('follows CODEBUDDY_CN_CONFIG_DIR for codebuddyCnHookService without leaking CODEBUDDY_CONFIG_DIR', () => {
    const custom = join(tmpdir(), 'orca-codebuddy-cn-config')
    const explicit = join(tmpdir(), 'explicit-codebuddy-cn')
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', join(tmpdir(), 'orca-intl-codebuddy'))
    vi.stubEnv('CODEBUDDY_CN_CONFIG_DIR', custom)

    expect(getConfigPath(CODEBUDDY_CN_HOOK_SETTINGS)).toBe(join(custom, 'settings.json'))
    expect(getConfigPath(CODEBUDDY_CN_HOOK_SETTINGS, explicit)).toBe(
      join(explicit, 'settings.json')
    )
    expect(codebuddyCnHookService.getStatus().configPath).toBe(join(custom, 'settings.json'))

    vi.stubEnv('CODEBUDDY_CN_CONFIG_DIR', '~/.codebuddy-cn-tilde')
    expect(getConfigPath(CODEBUDDY_CN_HOOK_SETTINGS)).toBe(
      join(home, '.codebuddy-cn-tilde', 'settings.json')
    )
    expect(codebuddyCnHookService.getStatus().configPath).toBe(
      join(home, '.codebuddy-cn-tilde', 'settings.json')
    )

    for (const invalid of ['', '   ', './relative-codebuddy-cn', 'relative-codebuddy-cn']) {
      vi.stubEnv('CODEBUDDY_CN_CONFIG_DIR', invalid)
      expect(getConfigPath(CODEBUDDY_CN_HOOK_SETTINGS)).toBe(
        join(home, '.codebuddy-cn', 'settings.json')
      )
      expect(codebuddyCnHookService.getStatus().configPath).toBe(
        join(home, '.codebuddy-cn', 'settings.json')
      )
    }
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
