import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { installWslOrcadAccountEnvDependencies } from '../../wsl/orcad/wsl-orcad-account-env'
import { registerWslOrcadHostEnvironment } from '../../wsl/orcad/wsl-orcad-host-environments'
import { callRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'
import { pushChangedDesktopSettings, pushDesktopSettings } from './wsl-host-desktop-settings-push'

vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn(async (_userData: string, _host: string, method: string) => ({
    ok: true,
    result:
      method === 'status.get'
        ? { capabilities: ['accounts.host-launch-env.v1', 'accounts.host-claude-usage-reads.v1'] }
        : {}
  }))
}))

afterEach(() => installWslOrcadAccountEnvDependencies(null))

const off: GlobalSettings = { ...getDefaultSettings('/made-up'), claudeOAuthUsageEnabled: false }
const store = { getSettings: () => off }
const userData = () => '/made-up'

it.each([
  [
    'is turned off',
    (host: { environmentId: string; distro: string }) =>
      pushChangedDesktopSettings({ claudeOAuthUsageEnabled: false }, userData, host, store)
  ],
  [
    'was turned off before the host connected',
    (host: { environmentId: string; distro: string }) => pushDesktopSettings(userData, host, store)
  ]
])(
  'stops a WSL host reading Claude usage when the switch %s, though its account can not be prepared',
  async (name, push) => {
    installWslOrcadAccountEnvDependencies({
      prepareClaudeLaunch: () => Promise.reject(new Error('made-up failure')),
      claudeTerminalEnv: () => ({}),
      prepareCodexHome: async () => null,
      managedAccountSelected: () => true,
      accountNotApplied: () => {}
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const environmentId = `wsl:${name}`
    registerWslOrcadHostEnvironment(environmentId, 'Ubuntu')
    push({ environmentId, distro: 'Ubuntu' })
    await vi.waitFor(() =>
      expect(
        vi
          .mocked(callRuntimeEnvironment)
          .mock.calls.filter(
            ([, host, method]) => host === environmentId && method !== 'status.get'
          )
          .map(([, , method, params]) => [method, params])[0]
      ).toEqual(['accounts.setHostClaudeUsageReads', { allowed: false }])
    )
  }
)
