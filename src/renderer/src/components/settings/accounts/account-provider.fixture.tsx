import { Settings } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SignInAgainButton } from './account-problem'
import { AccountProvider, ProviderDirectory } from './account-provider'
import { AddAccountDropdown } from './add-account-dropdown'
import { AccountRowActionButton } from './provider-account-list'

const usage: ProviderRateLimits = {
  provider: 'codex',
  session: null,
  weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  updatedAt: Date.UTC(2026, 11, 30),
  error: null,
  status: 'ok'
}

const title = (agent: 'codex' | 'claude' | 'antigravity', name: string) => (
  <span className="flex items-center gap-2">
    <AgentIcon agent={agent} size={16} />
    {name}
  </span>
)

function Rows({ expanded }: { expanded: string | null }) {
  return (
    <div className="@container/providers bg-background p-6">
      <ProviderDirectory
        value={{
          expanded,
          reveal: () => {},
          revealAddition: () => {},
          all: true,
          searchingSettings: false,
          settings: () => (
            <AccountRowActionButton
              className="size-8"
              icon={<Settings />}
              label="Settings"
              onClick={() => {}}
            />
          ),
          add: (id) =>
            id === 'accounts-gemini' ? null : (
              <AddAccountDropdown provider="Example">{null}</AddAccountDropdown>
            ),
          accountsLine: () => null,
          signInNew: () => ({ start: () => {}, disabled: false }),
          signIn: () => null
        }}
      >
        <SettingsGroup>
          <AccountProvider
            id="accounts-codex"
            name="Codex"
            title={title('codex', 'Codex')}
            current="work@example.com"
            limits={usage}
          >
            <p className="pb-3 text-sm">work@example.com</p>
          </AccountProvider>
          <AccountProvider
            id="accounts-claude"
            name="Claude"
            title={title('claude', 'Claude')}
            current="Claude CLI login"
            signInAgain={
              <SignInAgainButton
                identity="Claude CLI login"
                problem={{ lines: ['Sign-in expired'] }}
                onSignIn={() => {}}
              />
            }
          >
            {null}
          </AccountProvider>
          <AccountProvider
            id="accounts-antigravity"
            name="Antigravity"
            title={title('antigravity', 'Antigravity')}
            headerAction={
              <AddAccountDropdown provider="Antigravity" disabledReason="Install the agy CLI">
                {null}
              </AddAccountDropdown>
            }
          >
            {null}
          </AccountProvider>
          <AccountProvider
            id="accounts-gemini"
            name="Gemini"
            title="Gemini"
            current="work@example.com"
            limits={usage}
          >
            {null}
          </AccountProvider>
        </SettingsGroup>
      </ProviderDirectory>
    </div>
  )
}

export const closed = defineFixture({ width: 780, render: () => <Rows expanded={null} /> })
export const open = defineFixture({ width: 780, render: () => <Rows expanded="accounts-codex" /> })
/** A row with keyboard focus also shows its settings. */
export const closedFocused = defineFixture({
  width: 780,
  interact: (frame) => {
    frame.querySelectorAll<HTMLElement>('[data-provider-actions] > span').forEach((control) => {
      control.style.opacity = '1'
    })
  },
  render: () => <Rows expanded={null} />
})
export const closedMedium = defineFixture({ width: 540, render: () => <Rows expanded={null} /> })
export const closedNarrow = defineFixture({ width: 360, render: () => <Rows expanded={null} /> })
