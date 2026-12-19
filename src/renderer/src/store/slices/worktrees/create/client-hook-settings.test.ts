import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getDefaultRepoHookSettings } from '../../../../../../shared/workspace-setup/repo-hook-settings-defaults'
import { withClientSetupSettings } from './client-hook-settings'

function repo(executionHostId: Repo['executionHostId'], setup: string, policy?: 'ask'): Repo {
  const defaults = getDefaultRepoHookSettings()
  return {
    id: 'r1',
    path: '/p',
    displayName: 'r',
    badgeColor: '#000',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {}),
    hookSettings: {
      ...defaults,
      scripts: { ...defaults.scripts, setup },
      ...(policy ? { setupRunPolicy: policy } : {})
    }
  }
}

describe('withClientSetupSettings', () => {
  it('lets the prompt see the desktop script and ask policy a runtime row lacks', () => {
    const desktop = repo(undefined, 'pnpm i', 'ask')
    const runtimeRow = repo('runtime:env-1', '')
    const merged = withClientSetupSettings(runtimeRow, [desktop, runtimeRow])
    expect(merged?.hookSettings?.scripts.setup).toBe('pnpm i')
    expect(merged?.hookSettings?.setupRunPolicy).toBe('ask')
  })

  it("keeps the runtime host's own setup script", () => {
    const desktop = repo(undefined, 'pnpm i', 'ask')
    const runtimeRow = repo('runtime:env-1', 'make')
    expect(withClientSetupSettings(runtimeRow, [desktop, runtimeRow])).toBe(runtimeRow)
  })
})
