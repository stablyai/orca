import { describe, expect, it } from 'vitest'
import { prepareMcpCommandLaunch } from './mcp-command-launch'
import { heavyCommandChildLimits } from '../../shared/host-workloads/heavy-command-child-limits'
import { defaultHeavyCommandPolicy } from '../../shared/host-workloads/heavy-command-policy'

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

  it('restores stashed ORCA_NODE_OPTIONS and preserves preloads with heavy-command heap defaults', () => {
    const policy = defaultHeavyCommandPolicy(16 * 1024 ** 3)
    const server = { command: process.execPath, args: ['vitest.mjs', 'run'], env: {} }

    const explicit = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: {
        ORCA_NODE_OPTIONS: '--require ./preload.js --max-old-space-size=1536',
        ORCA_NODE_REPL_EXTERNAL_MODULE: './repl.js'
      }
    })
    expect(explicit.env.ORCA_NODE_OPTIONS).toBeUndefined()
    expect(explicit.env.NODE_OPTIONS).toBe('--require ./preload.js --max-old-space-size=1536')
    expect(explicit.env.NODE_REPL_EXTERNAL_MODULE).toBe('./repl.js')
    expect(
      heavyCommandChildLimits(server.command, server.args, explicit.env, policy).env.NODE_OPTIONS
    ).toBe('--require ./preload.js --max-old-space-size=1536')

    const preloadOnly = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: { ORCA_NODE_OPTIONS: '--require ./preload.js' }
    })
    expect(
      heavyCommandChildLimits(server.command, server.args, preloadOnly.env, policy).env.NODE_OPTIONS
    ).toBe('--require ./preload.js --max-old-space-size=4096')

    const cleared = prepareMcpCommandLaunch(server, process.cwd(), {
      platform: 'linux',
      baseEnv: { ORCA_NODE_OPTIONS: '' }
    })
    expect(cleared.env.NODE_OPTIONS).toBeUndefined()
  })
})
