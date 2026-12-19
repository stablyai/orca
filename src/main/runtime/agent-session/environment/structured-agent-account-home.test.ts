import { describe, expect, it } from 'vitest'
import {
  resolveStructuredClaudeAccountHomePath,
  resolveStructuredCodexAccountHomePath,
  resolveStructuredEnvAccountHomePath
} from './structured-agent-account-home'

describe('structured-agent-account-home Windows env variable casing', () => {
  it('reads case-varied CLAUDE_CONFIG_DIR on Windows and keeps exact-case on POSIX', async () => {
    const winHome = await resolveStructuredClaudeAccountHomePath({
      launchEnv: { Claude_Config_Dir: 'C:\\custom\\.claude' },
      wslDistro: null,
      platform: 'win32',
      getClaudeConfigDirectory: () => 'C:\\default\\.claude'
    })
    expect(winHome).toBe('C:\\custom\\.claude')

    const linuxHome = await resolveStructuredClaudeAccountHomePath({
      launchEnv: { claude_config_dir: '/wrong/.claude' },
      wslDistro: null,
      platform: 'linux',
      getClaudeConfigDirectory: () => '/default/.claude'
    })
    expect(linuxHome).toBe('/default/.claude')
  })

  it('reads case-varied CODEX_HOME on Windows and keeps exact-case on POSIX', async () => {
    const winHome = await resolveStructuredCodexAccountHomePath({
      launchEnv: { codex_home: 'C:\\custom\\.codex' },
      platform: 'win32',
      resolveLaunchHome: null
    })
    expect(winHome).toBe('C:\\custom\\.codex')

    const exactHome = await resolveStructuredCodexAccountHomePath({
      launchEnv: {
        codex_home: 'C:\\lower\\.codex',
        CODEX_HOME: 'C:\\upper\\.codex'
      },
      platform: 'win32',
      resolveLaunchHome: null
    })
    expect(exactHome).toBe('C:\\upper\\.codex')
  })

  it('reads case-varied ACP account home variables in resolveStructuredEnvAccountHomePath on Windows', () => {
    const winHome = resolveStructuredEnvAccountHomePath({
      launchEnv: { Cursor_Config_Dir: 'C:\\custom\\.cursor' },
      variable: 'CURSOR_CONFIG_DIR',
      defaultPath: (home) => `${home}\\.cursor`,
      homePath: 'C:\\Users\\Alice',
      platform: 'win32'
    })
    expect(winHome).toBe('C:\\custom\\.cursor')

    const blankWinHome = resolveStructuredEnvAccountHomePath({
      launchEnv: { Cursor_Config_Dir: '   ' },
      variable: 'CURSOR_CONFIG_DIR',
      defaultPath: (home) => `${home}\\.cursor`,
      homePath: 'C:\\Users\\Alice',
      platform: 'win32'
    })
    expect(blankWinHome).toBe('C:\\Users\\Alice\\.cursor')

    const linuxHome = resolveStructuredEnvAccountHomePath({
      launchEnv: { cursor_config_dir: '/wrong/.cursor' },
      variable: 'CURSOR_CONFIG_DIR',
      defaultPath: (home) => `${home}/.cursor`,
      homePath: '/Users/alice',
      platform: 'linux'
    })
    expect(linuxHome).toBe('/Users/alice/.cursor')
  })
})
