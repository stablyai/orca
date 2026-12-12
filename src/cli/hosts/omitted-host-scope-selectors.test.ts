import { describe, expect, it, vi } from 'vitest'
import { resolveOmittedHostScopeSelectors } from './omitted-host-scope-selectors'

vi.mock('../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [
    { id: 'win-id', name: 't14s (Win11)' },
    { id: 'mac-id', name: 'Mac' }
  ]
}))

describe('a listing’s omitted hosts', () => {
  it('names the answering server’s own WSL host by its relayed selector', async () => {
    const omitted = [
      'runtime:wsl%3Aubuntu-26.04',
      'runtime:unknown-server',
      'runtime:mac-id'
    ] as const
    expect(await resolveOmittedHostScopeSelectors(omitted, 't14s (Win11)')).toEqual([
      {
        hostId: 'runtime:wsl%3Aubuntu-26.04',
        selector: "--environment 'relayed-wsl:win-id:wsl%3Aubuntu-26.04'"
      },
      // Another server the answering one paired with is not reachable through it.
      { hostId: 'runtime:unknown-server', selector: null },
      { hostId: 'runtime:mac-id', selector: '--environment Mac' }
    ])
    // This machine's own listing has no server to relay through.
    expect((await resolveOmittedHostScopeSelectors(omitted))[0]?.selector).toBeNull()
  })
})
