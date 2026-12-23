import { describe, expect, it } from 'vitest'
import { buildPtyHostEnv } from './assembly'
import { oppositeCaseProxyEnvKeysToDelete } from './proxy-env'
import { assemblePtySpawnEnvDeletions } from '../spawn/spawn-env-deletions'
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
})
