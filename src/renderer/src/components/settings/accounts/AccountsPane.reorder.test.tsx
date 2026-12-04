// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { AccountsPane } from './AccountsPane'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ settingsSearchQuery: '' })
})

it.each(['Claude', 'Codex', 'Antigravity'])(
  'shows %s reorder controls only with automatic switching on',
  async (provider) => {
    const accounts = ['first', 'second'].map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    useAppStore.setState({ settingsSearchQuery: provider })
    vi.stubGlobal('api', {
      claudeAccounts: {
        list: async () => ({
          accounts: accounts.map((account) => ({
            ...account,
            authMethod: 'subscription-oauth',
            managedAuthRuntime: 'host'
          })),
          activeAccountId: null
        })
      },
      codexAccounts: {
        getPendingLoginUrl: async () => null,
        onPendingLoginUrlChanged: () => () => {},
        list: async () => ({
          accounts: accounts.map((account) => ({ ...account, managedHomeRuntime: 'host' })),
          activeAccountId: null
        })
      },
      codexConfigSync: { status: async () => ({ state: 'idle' }) },
      runtime: {
        call: async ({ method }: { method: string }) => {
          if (method !== 'accounts.antigravityList') {
            throw new Error(`Unexpected runtime call: ${method}`)
          }
          return {
            ok: true,
            result: {
              accounts: accounts.toReversed().map((account) => ({
                ...account,
                authMethod: 'consumer',
                subject: account.id
              })),
              activeAccountId: null,
              selectedAccountId: null,
              currentAccount: null,
              agyInstalled: false
            }
          }
        },
        subscribe: async () => ({ unsubscribe: () => {} })
      }
    })
    const settings: GlobalSettings = {
      ...getDefaultSettings('/fixture'),
      experimentalAccountSwitching: true,
      automaticAccountSwitching: null,
      providerAccountOrder: { claude: ['second', 'first'], codex: ['second', 'first'] }
    }
    const pane = (value: GlobalSettings) => (
      <TooltipProvider>
        <AccountsPane
          settings={value}
          updateSettings={() => {}}
          updateSettingsOrThrow={() => {}}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )
    const grips = () => screen.queryAllByRole('button', { name: /^Reorder / })
    const { rerender } = render(pane(settings))
    await screen.findByText('second@example.test')
    expect(grips()).toHaveLength(0)

    const accepted = { ...settings, automaticAccountSwitching: { acceptedAt: 1 } }
    rerender(pane(accepted))
    expect(grips()).toHaveLength(2)

    rerender(pane({ ...accepted, experimentalAccountSwitching: false }))
    expect(grips()).toHaveLength(0)
  }
)
