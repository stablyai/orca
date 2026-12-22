import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { ClaudeAccountSelection } from './selection/claude-account-selection'
import { ClaudeRuntimeAuthService } from './runtime-auth-service'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter,
  installClaudeWslProfileRouter
} from './profiles/routing/claude-profile-installed-router'

vi.mock('../wsl/discovery/distro-catalog', () => ({
  getWslHomeAsync: async () => null,
  listRunningWslDistrosAsync: async () => []
}))
vi.mock('../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({})
}))

it.each([true, false])(
  'removes an account after its WSL distro was deleted (selected %s)',
  async (selected) => {
    const root = mkdtempSync(join(tmpdir(), 'claude-deleted-distro-'))
    installFakeAppEnvironment({ getPath: () => root })
    let settings: GlobalSettings = {
      ...getDefaultSettings(root),
      claudeManagedAccounts: [
        {
          id: 'gone',
          email: 'saved@example.invalid',
          managedAuthRuntime: 'wsl',
          wslDistro: 'Ubuntu',
          wslLinuxAuthPath: '/home/test/.local/share/orca/claude-profiles/gone/home',
          managedAuthPath: '',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeClaudeManagedAccountIdsByRuntime: {
        host: null,
        wsl: { ubuntu: selected ? 'gone' : null }
      }
    }
    const platform = process.platform
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settings = { ...settings, ...patch }
      }
    }
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      const runtime = new ClaudeRuntimeAuthService(store)
      const selection = new ClaudeAccountSelection(
        store,
        {
          evictInactiveClaudeCache: () => {},
          refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
        },
        runtime
      )
      const result = await selection.remove('gone')
      expect(result.accounts).toEqual([])
      expect(settings.activeClaudeManagedAccountIdsByRuntime?.wsl.ubuntu).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      installClaudeProfileRouter(undefined)
      installClaudeWslProfileRouter(undefined)
      installClaudeObservedConfigDirs(undefined)
      rmSync(root, { force: true, recursive: true })
    }
  }
)
