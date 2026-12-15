import { SlidersHorizontal } from 'lucide-react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Button } from '../../../ui/button'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_DETECT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
  ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AccountQuery } from '../account-filter'
import { ProviderDirectory } from '../account-provider'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import { AntigravityAccountsSection } from './AntigravityAccountsSection'

const work = {
  id: 'work',
  email: 'work@example.com',
  subject: 'work',
  authMethod: 'consumer',
  createdAt: Date.UTC(2026, 10, 20),
  updatedAt: Date.UTC(2026, 10, 20)
}

const personal = {
  ...work,
  id: 'personal',
  email: 'personal@example.com',
  subject: 'personal'
}

const CAPABILITIES = [
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_DETECT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
  ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY
] as const

const META = {
  runtimeId: 'fixture-runtime'
}

const ok = <T,>(result: T) => ({ id: 'fixture-req', ok: true as const, result, _meta: META })

let signInRevision = 0

function setupRuntime(state: AntigravityAccountState): void {
  setLocalRuntimeCapabilitiesForTests([...CAPABILITIES])
  const baseRuntime = window.api.runtime
  window.api.runtime = {
    ...baseRuntime,
    getStatus: async () => ({
      runtimeId: 'fixture-runtime',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: 1,
      liveTabCount: 1,
      liveLeafCount: 1,
      capabilities: [...CAPABILITIES]
    }),
    call: async ({ method }) => {
      switch (method) {
        case 'accounts.antigravityList':
          return ok(state)
        case 'accounts.antigravityChatAuthGet':
          return ok({ method: 'oauth-personal' })
        case 'accounts.antigravityChatAuthDetect':
          return ok({ gateway: { available: false } })
        default:
          return ok(null)
      }
    },
    subscribe: async ({ method }, onResponse) => {
      if (method === 'accounts.antigravityChatSignInSubscribe') {
        const revision = ++signInRevision
        queueMicrotask(() =>
          onResponse(
            ok({
              revision,
              flow: null,
              auth: state.currentAccount ? 'signed-in' : 'signed-out'
            })
          )
        )
      } else if (method === 'accounts.antigravityLoginSubscribe') {
        queueMicrotask(() => onResponse(ok({ loginRevision: 1 })))
      }
      return { unsubscribe: () => {}, sendBinary: () => {} }
    }
  }
}

function renderExpanded(): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background p-6">
      <div className="@container/providers">
        <AccountQuery value="">
          <ProviderDirectory
            value={{
              expanded: ACCOUNTS_SECTION_IDS.antigravity,
              reveal: () => {},
              all: true,
              searchingSettings: false,
              controls: () => (
                <Button
                  size="icon-sm"
                  variant="ghost-muted-inset"
                  aria-label="Antigravity settings"
                >
                  <SlidersHorizontal />
                </Button>
              )
            }}
          >
            <SettingsGroup>
              <AntigravityAccountsSection
                owner={{ kind: 'local' }}
                accountSwitchingEnabled={false}
                reorderEnabled={false}
                target={{ runtime: 'host' }}
                label="this computer"
                ownerPlatform="darwin"
              />
            </SettingsGroup>
          </ProviderDirectory>
        </AccountQuery>
      </div>
    </div>
  )
}

const signedInState: AntigravityAccountState = {
  accounts: [work, personal],
  activeAccountId: work.id,
  selectedAccountId: work.id,
  agyInstalled: true,
  currentAccount: {
    email: work.email,
    subject: work.subject,
    authMethod: 'consumer',
    identityKnown: true
  }
}

const missingAgyState: AntigravityAccountState = {
  accounts: [],
  activeAccountId: null,
  selectedAccountId: null,
  agyInstalled: false,
  currentAccount: null
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

export const expanded = defineFixture({
  width: 720,
  setup: () => setupRuntime(signedInState),
  interact: async (frame) => {
    await waitFor(
      () =>
        Boolean(
          frame.textContent?.includes('work@example.com') &&
          frame.querySelector<HTMLButtonElement>('[role="combobox"]:not([disabled])')
        ),
      'enabled Sign in with picker'
    )
  },
  render: renderExpanded
})

export const expandedPickerOpen = defineFixture({
  width: 720,
  setup: () => setupRuntime(signedInState),
  interact: async (frame) => {
    await waitFor(
      () =>
        Boolean(
          frame.textContent?.includes('work@example.com') &&
          frame.querySelector<HTMLButtonElement>('[role="combobox"]:not([disabled])')
        ),
      'enabled Sign in with picker'
    )
    const trigger = frame.querySelector<HTMLButtonElement>('[role="combobox"]')
    if (!trigger) {
      throw new Error('Select trigger not found')
    }
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await waitFor(
      () => Boolean(document.body.textContent?.includes('Shared with agy in the terminal')),
      'Select dropdown options'
    )
  },
  render: renderExpanded
})

export const expandedAgyMissing = defineFixture({
  width: 720,
  setup: () => setupRuntime(missingAgyState),
  interact: async (frame) => {
    await waitFor(
      () =>
        Boolean(
          frame.textContent?.includes('Not signed in') &&
          frame.textContent?.includes('Check again') &&
          frame.querySelector<HTMLButtonElement>('[role="combobox"]:not([disabled])')
        ),
      'missing agy state'
    )
  },
  render: renderExpanded
})
