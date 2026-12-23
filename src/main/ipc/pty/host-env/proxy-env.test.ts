import { describe, expect, it } from 'vitest'
import { buildPtyHostEnv } from './assembly'
import { oppositeCaseProxyEnvKeysToDelete } from './proxy-env'
import { assemblePtySpawnEnvDeletions } from '../spawn/spawn-env-deletions'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import {
  effectiveLaunchEnv,
  terminalMcpRelayEnv
} from '../../../mcp-servers/terminal/terminal-mcp-delivery'
import type { BuildPtyHostEnvOptions } from './types'

const GLOBAL_PROXY = {
  httpProxyUrl: 'http://127.0.0.1:8080',
  httpProxyBypassRules: 'global.local'
}

function baseOpts(overrides: Partial<BuildPtyHostEnvOptions> = {}): BuildPtyHostEnvOptions {
  return {
    isPackaged: false,
    userDataPath: '/tmp/orca-proxy-env-test',
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: false,
    networkProxySettings: GLOBAL_PROXY,
    ...overrides
  }
}

describe('PTY configured proxy precedence', () => {
  it('skips overridden global proxy spellings, drops opposite-case inherited shell aliases, and keeps other schemes intact', () => {
    const explicitEnv = { HTTPS_PROXY: 'http://127.0.0.1:8787' }
    const baseEnv: Record<string, string> = {
      https_proxy: 'http://127.0.0.1:1111',
      Https_Proxy: 'http://127.0.0.1:1112',
      http_proxy: 'http://127.0.0.1:2222',
      ALL_PROXY: 'http://127.0.0.1:3333',
      ...explicitEnv
    }

    buildPtyHostEnv('pty-1', baseEnv, baseOpts({ explicitEnv }))

    expect(baseEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
    expect(baseEnv.https_proxy).toBeUndefined()
    expect(baseEnv.Https_Proxy).toBeUndefined()
    expect(baseEnv.HTTP_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.http_proxy).toBe('http://127.0.0.1:8080')
    expect(baseEnv.ALL_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.all_proxy).toBe('http://127.0.0.1:8080')
    expect(baseEnv.NO_PROXY).toBe('global.local')
    expect(baseEnv.no_proxy).toBe('global.local')
  })

  it('lets lowercase explicit proxy override beat global and inherited uppercase proxy while keeping other schemes', () => {
    const explicitEnv = { https_proxy: 'http://127.0.0.1:8787', NO_PROXY: 'agent.local' }
    const baseEnv: Record<string, string> = {
      HTTPS_PROXY: 'http://127.0.0.1:1111',
      no_proxy: 'shell.local',
      ...explicitEnv
    }

    buildPtyHostEnv('pty-2', baseEnv, baseOpts({ explicitEnv }))

    expect(baseEnv.https_proxy).toBe('http://127.0.0.1:8787')
    expect(baseEnv.HTTPS_PROXY).toBeUndefined()
    expect(baseEnv.NO_PROXY).toBe('agent.local')
    expect(baseEnv.no_proxy).toBeUndefined()
    expect(baseEnv.HTTP_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.ALL_PROXY).toBe('http://127.0.0.1:8080')
  })

  it('still lets global proxy beat shell-inherited proxy when the launch sets no explicit proxy', () => {
    const baseEnv: Record<string, string> = {
      HTTPS_PROXY: 'http://127.0.0.1:1111',
      https_proxy: 'http://127.0.0.1:1111',
      http_proxy: 'http://127.0.0.1:2222',
      no_proxy: 'shell.local'
    }

    buildPtyHostEnv('pty-3', baseEnv, baseOpts({ explicitEnv: {} }))

    expect(baseEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.https_proxy).toBe('http://127.0.0.1:8080')
    expect(baseEnv.HTTP_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.http_proxy).toBe('http://127.0.0.1:8080')
    expect(baseEnv.ALL_PROXY).toBe('http://127.0.0.1:8080')
    expect(baseEnv.NO_PROXY).toBe('global.local')
    expect(baseEnv.no_proxy).toBe('global.local')
  })

  it('adds opposite-case proxy deletions for daemon spawns without deleting other schemes or unset NO_PROXY', () => {
    const daemonEnv: Record<string, string> = { HTTPS_PROXY: 'http://127.0.0.1:8787' }
    buildPtyHostEnv(
      'pty-4',
      daemonEnv,
      baseOpts({
        explicitEnv: { ...daemonEnv },
        networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:8080', httpProxyBypassRules: '' }
      })
    )

    const { env, envToDelete } = assemblePtySpawnEnvDeletions({
      env: daemonEnv,
      callerEnvToDelete: undefined,
      agentTeamsEnvToDelete: [],
      isDaemonHostSpawn: true,
      connectionId: null,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false,
      codexResumeHomeSelected: false,
      settings: undefined
    })

    expect(env?.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
    expect(env?.HTTP_PROXY).toBe('http://127.0.0.1:8080')
    expect(env?.ALL_PROXY).toBe('http://127.0.0.1:8080')
    expect(envToDelete).toContain('https_proxy')
    expect(envToDelete).not.toContain('HTTPS_PROXY')
    expect(envToDelete).not.toContain('HTTP_PROXY')
    expect(envToDelete).not.toContain('ALL_PROXY')
    expect(envToDelete).not.toContain('NO_PROXY')
    expect(envToDelete).not.toContain('no_proxy')

    expect(
      oppositeCaseProxyEnvKeysToDelete(
        { HTTPS_PROXY: 'http://127.0.0.1:8787' },
        [],
        { Https_Proxy: 'http://127.0.0.1:1111' },
        'win32'
      )
    ).toEqual(['https_proxy', 'Https_Proxy'])
  })

  it('keeps configured global bypass rules and loopback entries when MCP relay writes NO_PROXY before local PTY host env', async () => {
    const tools = await SessionMcpTools.for(
      { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token' }) },
      { bot: null, agent: 'claude' },
      {
        host: {
          folder: '/tmp/orca-proxy-env-test',
          servers: [
            {
              name: 'calendar',
              url: 'https://calendar.example/mcp',
              transport: 'http',
              credential: 'secret'
            }
          ]
        }
      }
    )
    const prevNoProxy = process.env.NO_PROXY
    const prevLowerNoProxy = process.env.no_proxy
    process.env.NO_PROXY = 'shell.local'
    process.env.no_proxy = 'shell.local'
    try {
      const explicitEnv: Record<string, string> = { HTTPS_PROXY: 'http://127.0.0.1:8787' }
      Object.assign(explicitEnv, terminalMcpRelayEnv(explicitEnv, [], tools, false, GLOBAL_PROXY))
      const baseEnv: Record<string, string> = { ...explicitEnv }

      buildPtyHostEnv('pty-5', baseEnv, baseOpts({ explicitEnv }))

      expect(baseEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
      expect(baseEnv.NO_PROXY).toBe('global.local,127.0.0.1,localhost,::1')
      expect(baseEnv.no_proxy).toBe('global.local,127.0.0.1,localhost,::1')

      // Explicit launch NO_PROXY overrides global bypass while still keeping loopback and dropping inherited shell aliases.
      const customNoProxy = terminalMcpRelayEnv(
        { NO_PROXY: 'agent.local' },
        ['no_proxy'],
        tools,
        false,
        GLOBAL_PROXY
      )
      expect(customNoProxy.NO_PROXY).toBe('agent.local,127.0.0.1,localhost,::1')
      expect(customNoProxy.no_proxy).toBe('agent.local,127.0.0.1,localhost,::1')
    } finally {
      if (prevNoProxy === undefined) {
        delete process.env.NO_PROXY
      } else {
        process.env.NO_PROXY = prevNoProxy
      }
      if (prevLowerNoProxy === undefined) {
        delete process.env.no_proxy
      } else {
        process.env.no_proxy = prevLowerNoProxy
      }
    }
  })

  it('keeps explicit proxies when Windows MCP effectiveLaunchEnv applies opposite-case alias deletions', () => {
    const prevLower = process.env.https_proxy
    const prevMixed = process.env.Https_Proxy
    const prevInheritedDrop = process.env.Inherited_Drop
    process.env.https_proxy = 'http://127.0.0.1:1111'
    process.env.Https_Proxy = 'http://127.0.0.1:1112'
    process.env.Inherited_Drop = 'stale'
    try {
      const aliasDeletions = oppositeCaseProxyEnvKeysToDelete(
        { HTTPS_PROXY: 'http://127.0.0.1:8787' },
        [],
        process.env,
        'win32'
      )
      const resolved = effectiveLaunchEnv(
        {
          env: { HTTPS_PROXY: 'http://127.0.0.1:8787', DROP_ME: '1' },
          envToDelete: [...aliasDeletions, 'DROP_ME', 'INHERITED_DROP'],
          command: 'claude',
          shell: 'powershell'
        },
        'win32'
      )

      expect(resolved.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
      expect(resolved.https_proxy).toBeUndefined()
      expect(resolved.Https_Proxy).toBeUndefined()
      expect(resolved.DROP_ME).toBeUndefined()
      expect(resolved.Inherited_Drop).toBeUndefined()
    } finally {
      if (prevLower === undefined) {
        delete process.env.https_proxy
      } else {
        process.env.https_proxy = prevLower
      }
      if (prevMixed === undefined) {
        delete process.env.Https_Proxy
      } else {
        process.env.Https_Proxy = prevMixed
      }
      if (prevInheritedDrop === undefined) {
        delete process.env.Inherited_Drop
      } else {
        process.env.Inherited_Drop = prevInheritedDrop
      }
    }
  })
})
