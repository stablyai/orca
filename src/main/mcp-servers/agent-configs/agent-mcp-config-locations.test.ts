import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentMcpConfigLocations, codexSourceHome } from './agent-mcp-config-locations'

const HOME = '/home/tester'

describe('agentMcpConfigLocations Windows case-insensitive env lookup', () => {
  it('resolves mixed-case and lowercase config dir env vars on Windows', async () => {
    const context = {
      homeDir: HOME,
      platform: 'win32' as const,
      env: {
        xdg_config_home: 'C:\\Users\\alice\\xdg-config',
        OpenCode_Config_Dir: 'C:\\Users\\alice\\opencode-custom',
        opencode_config: 'C:\\Users\\alice\\explicit-opencode.json',
        Copilot_Home: 'C:\\Users\\alice\\copilot-custom',
        pi_coding_agent_dir: 'C:\\Users\\alice\\pi-custom',
        Grok_Home: 'C:\\Users\\alice\\grok-custom',
        cursor_config_dir: 'C:\\Users\\alice\\cursor-custom',
        factory_home_override: 'C:\\Users\\alice\\droid-custom'
      }
    }

    expect((await agentMcpConfigLocations('opencode', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\opencode-custom', 'opencode.json'),
      join('C:\\Users\\alice\\opencode-custom', 'opencode.jsonc'),
      'C:\\Users\\alice\\explicit-opencode.json'
    ])
    expect((await agentMcpConfigLocations('amp', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\xdg-config', 'amp', 'settings.json')
    ])
    expect((await agentMcpConfigLocations('copilot', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\copilot-custom', 'mcp-config.json')
    ])
    expect((await agentMcpConfigLocations('pi', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\pi-custom', 'mcp.json')
    ])
    expect((await agentMcpConfigLocations('grok', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\grok-custom', 'config.toml')
    ])
    expect((await agentMcpConfigLocations('cursor', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\cursor-custom', 'mcp.json')
    ])
    expect((await agentMcpConfigLocations('droid', context)).map((l) => l.path)).toEqual([
      join('C:\\Users\\alice\\droid-custom', '.factory', 'mcp.json')
    ])
  })

  it('resolves lowercase codex_home and orca_codex_home in codexSourceHome on Windows', () => {
    const customCodex = 'C:\\Users\\alice\\custom-codex'
    expect(
      codexSourceHome({
        homeDir: HOME,
        platform: 'win32',
        env: { codex_home: `  ${customCodex}  ` }
      })
    ).toBe(customCodex)

    expect(
      codexSourceHome({
        homeDir: HOME,
        platform: 'win32',
        env: { codex_home: customCodex, orca_codex_home: customCodex }
      })
    ).toBe(join(HOME, '.codex'))
  })

  it('keeps exact-case matching on POSIX platforms', async () => {
    const context = {
      homeDir: HOME,
      platform: 'linux' as const,
      env: { copilot_home: '/custom/copilot', codex_home: '/custom/codex' }
    }

    expect((await agentMcpConfigLocations('copilot', context)).map((l) => l.path)).toEqual([
      join(HOME, '.copilot', 'mcp-config.json')
    ])
    expect(codexSourceHome(context)).toBe(join(HOME, '.codex'))
  })
})
