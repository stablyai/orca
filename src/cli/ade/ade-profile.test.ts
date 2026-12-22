import { describe, expect, it } from 'vitest'
import { assertAdeEnvironment, buildAdeEnvironment, resolveAdeProfile } from './ade-profile'

describe('Persistant ADE profile isolation', () => {
  it('creates independent data, runtime and provider roots', () => {
    const profile = resolveAdeProfile({ homeDir: '/home/alice' })
    expect(profile.port).toBe(6810)
    expect(profile.dataDir).toBe('/home/alice/.persistant-ade/data')
    expect(profile.runtimeDir).toBe('/home/alice/.persistant-ade/runtime')
    expect(profile.providerHomeDir).toBe('/home/alice/.persistant-ade/provider-home')
    expect(buildAdeEnvironment(profile).ORCA_USER_DATA).toBe(profile.dataDir)
  })

  it('rejects official profile roots and port', () => {
    expect(() =>
      resolveAdeProfile({ homeDir: '/home/alice', dataDir: '/home/alice/.orca' })
    ).toThrow(/official Orca directory/)
    expect(() => resolveAdeProfile({ homeDir: '/home/alice', port: 6800 })).toThrow(/official port/)
  })

  it('rejects overlapping managed roots', () => {
    expect(() =>
      resolveAdeProfile({
        homeDir: '/home/alice',
        dataDir: '/home/alice/.persistant-ade/data',
        runtimeDir: '/home/alice/.persistant-ade/data/runtime'
      })
    ).toThrow(/must be separate directories/)
  })

  it('fails closed when provider variables point at official data', () => {
    expect(() =>
      assertAdeEnvironment(
        {
          ORCA_USER_DATA: '/home/alice/.orca',
          ORCA_USER_DATA_PATH: '/home/alice/.persistant-ade/data',
          CODEX_HOME: '/home/alice/.persistant-ade/provider-home/.codex',
          CLAUDE_CONFIG_DIR: '/home/alice/.persistant-ade/provider-home/.claude'
        },
        '/home/alice'
      )
    ).toThrow(/official Orca directory/)
  })
})
