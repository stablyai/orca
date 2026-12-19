import { describe, expect, it } from 'vitest'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
import { claudeLaunchDestinationHome } from './claude-launch-destination-home'

describe('Claude launch CLAUDE_CONFIG_DIR Windows casing', () => {
  it('reads mixed-case and lowercase Claude_Config_Dir in claudeLaunchDestinationHome on Windows', () => {
    const prep = { provenance: 'system' as const, configDir: 'C:\\managed\\.claude' }
    expect(
      claudeLaunchDestinationHome(
        prep,
        { Claude_Config_Dir: 'C:\\custom\\.claude' },
        'C:\\default\\.claude',
        'win32'
      )
    ).toBe('C:\\custom\\.claude')
    expect(
      claudeLaunchDestinationHome(
        prep,
        { claude_config_dir: 'C:\\lower\\.claude' },
        'C:\\default\\.claude',
        'win32'
      )
    ).toBe('C:\\lower\\.claude')
  })

  it('ignores blank case-varied Claude_Config_Dir and falls back to systemDefaultHome on Windows', () => {
    const prep = { provenance: 'system' as const, configDir: 'C:\\managed\\.claude' }
    expect(
      claudeLaunchDestinationHome(
        prep,
        { Claude_Config_Dir: '   ' },
        'C:\\default\\.claude',
        'win32'
      )
    ).toBe('C:\\default\\.claude')
  })

  it('keeps CLAUDE_CONFIG_DIR exact-case in claudeLaunchDestinationHome on POSIX', () => {
    const prep = { provenance: 'system' as const, configDir: '/managed/.claude' }
    expect(
      claudeLaunchDestinationHome(
        prep,
        { claude_config_dir: '/wrong/.claude' },
        '/default/.claude',
        'linux'
      )
    ).toBe('/default/.claude')
  })

  it('records case-varied CLAUDE_CONFIG_DIR in system receipt from prepareClaudeLaunchAccount on Windows', async () => {
    const receipt = await prepareClaudeLaunchAccount(
      undefined,
      { Claude_Config_Dir: 'C:\\custom\\.claude' },
      'C:\\saved\\.claude',
      true,
      'win32'
    )
    expect(receipt).toEqual({
      route: 'system',
      home: 'C:\\custom\\.claude',
      configDir: 'C:\\custom\\.claude'
    })
  })

  it('keeps CLAUDE_CONFIG_DIR exact-case in prepareClaudeLaunchAccount on POSIX', async () => {
    const receipt = await prepareClaudeLaunchAccount(
      undefined,
      { claude_config_dir: '/wrong/.claude' },
      '/saved/.claude',
      false,
      'linux'
    )
    expect(receipt).toEqual({
      route: 'system',
      home: '/saved/.claude',
      configDir: null
    })
  })
})
