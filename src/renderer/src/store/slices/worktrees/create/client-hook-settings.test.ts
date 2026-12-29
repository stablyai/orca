import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { withClientSetupSettings } from './client-hook-settings'

function repo(
  executionHostId: Repo['executionHostId'],
  setup: string,
  policy?: NonNullable<Repo['hookSettings']>['setupRunPolicy'],
  commandSourcePolicy?: NonNullable<Repo['hookSettings']>['commandSourcePolicy']
): Repo {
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
      ...(policy ? { setupRunPolicy: policy } : {}),
      ...(commandSourcePolicy ? { commandSourcePolicy } : {})
    }
  }
}

describe('withClientSetupSettings', () => {
  it('lets the prompt see the desktop script without changing runtime policy', () => {
    const desktop = repo(undefined, 'pnpm i', 'ask')
    const runtimeRow = repo('runtime:env-1', '')
    const merged = withClientSetupSettings(runtimeRow, [desktop, runtimeRow])
    expect(merged?.hookSettings?.scripts.setup).toBe('pnpm i')
    expect(merged?.hookSettings?.setupRunPolicy).toBe('run-by-default')
  })

  it("keeps the runtime host's own setup script", () => {
    const desktop = repo(undefined, 'pnpm i', 'ask')
    const runtimeRow = repo('runtime:env-1', 'make')
    expect(withClientSetupSettings(runtimeRow, [desktop, runtimeRow])).toBe(runtimeRow)
  })

  it("keeps the runtime host's setup and command source policies", () => {
    const desktop = repo(undefined, 'pnpm i', 'run-by-default', 'local-only')
    const runtimeRow = repo('runtime:env-1', '', 'skip-by-default', 'shared-only')
    const merged = withClientSetupSettings(runtimeRow, [desktop, runtimeRow])

    expect(merged?.hookSettings?.setupRunPolicy).toBe('skip-by-default')
    expect(merged?.hookSettings?.commandSourcePolicy).toBe('shared-only')
  })
})
