import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ClaudeRuntimeAuthService } from './runtime-auth-service'

it('refreshes only host-managed profiles that exist on disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-runtime-auth-'))
  try {
    const systemHome = join(root, 'system')
    const dataRoot = join(root, 'data')
    mkdirSync(systemHome)
    writeFileSync(join(systemHome, 'settings.json'), '{}')
    for (const accountId of ['host-account', 'wsl-account', 'orphan-account']) {
      mkdirSync(join(dataRoot, 'claude-profiles', accountId, 'home'), { recursive: true })
    }
    const prepareAccount = vi.fn(async (accountId: string) =>
      join(dataRoot, 'claude-profiles', accountId, 'home')
    )
    type RuntimeAuthServiceHarness = {
      dataRoot: string
      router: {
        systemDefaultHome(): string
        prepareAccount(
          accountId: string,
          fresh: boolean,
          requireSettingsSynced: boolean
        ): Promise<string>
      }
      store: {
        getSettings(): {
          claudeManagedAccounts: { id: string; managedAuthRuntime?: 'host' | 'wsl' }[]
        }
      }
      pendingProfileSettings: Set<string>
      pendingProfileDiscovery: boolean
      refreshingProfileSettings: Map<string, Promise<void>>
      removingProfileAccounts: Set<string>
      profileDiscoveryGeneration: number
      refreshProfileSettings(accountIds?: Iterable<string>): Promise<void>
    }
    const prototype: ClaudeRuntimeAuthService = Object.create(ClaudeRuntimeAuthService.prototype)
    const service: RuntimeAuthServiceHarness = Object.assign(prototype, {
      dataRoot,
      router: { systemDefaultHome: () => systemHome, prepareAccount },
      store: {
        getSettings: () => ({
          claudeManagedAccounts: [
            { id: 'host-account' },
            { id: 'wsl-account', managedAuthRuntime: 'wsl' as const }
          ]
        })
      },
      pendingProfileSettings: new Set<string>(),
      pendingProfileDiscovery: false,
      refreshingProfileSettings: new Map<string, Promise<void>>(),
      removingProfileAccounts: new Set<string>(),
      profileDiscoveryGeneration: 0
    })

    await service.refreshProfileSettings()

    expect(prepareAccount).toHaveBeenCalledTimes(1)
    expect(prepareAccount).toHaveBeenCalledWith('host-account', true, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
