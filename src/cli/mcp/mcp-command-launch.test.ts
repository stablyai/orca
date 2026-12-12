import { describe, expect, it } from 'vitest'
import { prepareMcpCommandLaunch } from './mcp-command-launch'

describe('prepareMcpCommandLaunch ORCA_USER_DATA_PATH boundary', () => {
  it('preserves ORCA_USER_DATA_PATH only for opted-in structured-session launches', () => {
    const server = { command: process.execPath, args: ['server.js'], env: {} }
    const sealedBase = {
      ORCA_STRUCTURED_SESSION: '1',
      ORCA_AGENT_SESSION_ID: 'chat-1',
      ORCA_USER_DATA_PATH: '/custom/orca-profile',
      ELECTRON_RUN_AS_NODE: '1',
      ORCA_MCP_STDIO_TARGET: '{"command":"node"}'
    }

    const bridged = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: sealedBase,
      preserveUserDataPath: true
    })
    expect(bridged.env.ORCA_USER_DATA_PATH).toBe('/custom/orca-profile')
    expect(bridged.env.ORCA_AGENT_SESSION_ID).toBe('chat-1')
    expect(bridged.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(bridged.env.ORCA_MCP_STDIO_TARGET).toBeUndefined()

    // Default callers (orca mcp connect / exec) and non-structured shells still strip it.
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), { platform: 'linux', baseEnv: sealedBase }).env
        .ORCA_USER_DATA_PATH
    ).toBeUndefined()
    expect(
      prepareMcpCommandLaunch(server, process.cwd(), {
        platform: 'linux',
        baseEnv: { ORCA_USER_DATA_PATH: '/custom/orca-profile', ORCA_STRUCTURED_SESSION: '' },
        preserveUserDataPath: true
      }).env.ORCA_USER_DATA_PATH
    ).toBeUndefined()
  })

  it('matches structured marker and ORCA_USER_DATA_PATH case-insensitively on Windows', () => {
    const server = { command: 'C:\\node\\node.exe', args: ['server.js'], env: {} }
    const winBase = {
      orca_structured_session: '1',
      orca_user_data_path: 'C:\\Users\\alice\\AppData\\Roaming\\orca-dev',
      orca_mcp_stdio_target_0: 'chunk'
    }

    const kept = prepareMcpCommandLaunch(server, 'C:\\work', {
      platform: 'win32',
      baseEnv: winBase,
      preserveUserDataPath: true
    })
    expect(kept.env.orca_user_data_path).toBe('C:\\Users\\alice\\AppData\\Roaming\\orca-dev')
    expect(kept.env.orca_mcp_stdio_target_0).toBeUndefined()

    const overridden = prepareMcpCommandLaunch(
      { ...server, env: { ORCA_USER_DATA_PATH: 'C:\\explicit\\profile' } },
      'C:\\work',
      { platform: 'win32', baseEnv: winBase, preserveUserDataPath: true }
    )
    expect(overridden.env.ORCA_USER_DATA_PATH).toBe('C:\\explicit\\profile')
    expect(overridden.env.orca_user_data_path).toBeUndefined()
  })
})
