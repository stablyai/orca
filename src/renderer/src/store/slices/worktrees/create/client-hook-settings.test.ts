import { describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { pickClientHookSettings, withClientSetupSettings } from './client-hook-settings'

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

describe('pickClientHookSettings', () => {
  it('ships Dev Container steps only with the script they make up', () => {
    const shipped = (setup: string, devcontainerCommands: string[]) =>
      pickClientHookSettings({
        ...getDefaultRepoHookSettings(),
        scripts: { setup, devcontainerCommands, archive: '' }
      }).hookSettings?.scripts

    expect(shipped('exit 0\nmake', ['exit 0', 'make'])).toEqual({
      setup: 'exit 0\nmake',
      devcontainerCommands: ['exit 0', 'make']
    })
    expect(shipped('make all', ['exit 0', 'make'])).toEqual({ setup: 'make all' })
    expect(shipped('', ['exit 0', 'make'])).toBeUndefined()
    const oversized = 'x'.repeat(100_001)
    expect(shipped(oversized, [oversized])).toBeUndefined()
  })
})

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

  it.each([
    { shipped: 'run-both', host: undefined, setup: 'pnpm i', merged: 'run-both' },
    { shipped: 'shared-only', host: undefined, setup: 'pnpm i', merged: 'shared-only' },
    { shipped: 'run-both', host: 'local-only', setup: 'pnpm i', merged: 'local-only' },
    // Without a setup script to order, the desktop policy must not hide the host's orca.yaml.
    { shipped: 'local-only', host: undefined, setup: '', merged: undefined }
  ] as const)(
    'merges shipped $shipped over host $host with script "$setup" as $merged',
    ({ shipped, host, setup, merged }) => {
      const desktop = repo(undefined, setup, undefined, shipped)
      const archiveOnly = {
        ...desktop,
        hookSettings: {
          ...getDefaultRepoHookSettings(),
          commandSourcePolicy: shipped,
          scripts: { setup, archive: 'make clean' }
        }
      }
      const runtimeRow = repo('runtime:env-1', '', undefined, host)
      for (const row of [desktop, archiveOnly]) {
        expect(
          withClientSetupSettings(runtimeRow, [row, runtimeRow])?.hookSettings?.commandSourcePolicy
        ).toBe(merged)
      }
    }
  )
})
