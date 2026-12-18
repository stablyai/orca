import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getDefaultPiAgentDir } from '../../pi/managed-extensions/titlebar-extension-service'
import { resolvePiTerminalMcpAgentDir } from './terminal-mcp-pi-adapter'

describe('resolvePiTerminalMcpAgentDir', () => {
  it('falls back past blank or relative env overrides instead of returning a relative path', () => {
    const validDir = resolve(tmpdir(), 'orca-pi-agent')

    expect(
      resolvePiTerminalMcpAgentDir({
        ORCA_PI_SOURCE_AGENT_DIR: '   ',
        PI_CODING_AGENT_DIR: `  ${validDir}  `
      })
    ).toBe(validDir)

    expect(
      resolvePiTerminalMcpAgentDir({
        ORCA_PI_SOURCE_AGENT_DIR: '',
        PI_CODING_AGENT_DIR: 'relative/pi-agent'
      })
    ).toBe(getDefaultPiAgentDir('pi', undefined))

    expect(resolvePiTerminalMcpAgentDir({ PI_CODING_AGENT_DIR: '' })).toBe(
      getDefaultPiAgentDir('pi', undefined)
    )
  })

  it('expands a leading tilde in ORCA_PI_SOURCE_AGENT_DIR and PI_CODING_AGENT_DIR', () => {
    const home = homedir()
    expect(resolvePiTerminalMcpAgentDir({ PI_CODING_AGENT_DIR: '~/custom-pi' }, home)).toBe(
      join(home, 'custom-pi')
    )
    expect(
      resolvePiTerminalMcpAgentDir(
        { ORCA_PI_SOURCE_AGENT_DIR: '~/source-pi', PI_CODING_AGENT_DIR: '~/ignored-pi' },
        home
      )
    ).toBe(join(home, 'source-pi'))
  })

  it('matches env var names case-insensitively on Windows and case-sensitively on POSIX', () => {
    const home = homedir()
    expect(
      resolvePiTerminalMcpAgentDir(
        { pi_coding_agent_dir: 'C:\\Users\\alice\\custom-pi' },
        home,
        'win32'
      )
    ).toBe('C:\\Users\\alice\\custom-pi')

    expect(
      resolvePiTerminalMcpAgentDir(
        {
          orca_pi_source_agent_dir: 'C:\\Users\\alice\\source-pi',
          PI_CODING_AGENT_DIR: 'C:\\Users\\alice\\fallback-pi'
        },
        home,
        'win32'
      )
    ).toBe('C:\\Users\\alice\\source-pi')

    expect(
      resolvePiTerminalMcpAgentDir({ pi_coding_agent_dir: '/home/alice/custom-pi' }, home, 'linux')
    ).toBe(getDefaultPiAgentDir('pi', undefined))
  })
})
