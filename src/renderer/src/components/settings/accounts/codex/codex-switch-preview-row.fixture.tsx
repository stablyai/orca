import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { indexAccountUsageObservations } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AutomaticAccountSwitchingSetting } from '../providers/AutomaticAccountSwitchingSetting'
import { AccountSwitchPreviewRow } from '../account-switch-preview-row'
import { ProfileSwitchPreviews } from '../providers/profile-switch-previews'
import { AntigravitySwitchPreviews } from '../providers/antigravity-switch-previews'
import { previewCodexAccountSwitch } from '../../../../../../shared/agent-accounts/codex/codex-switch-preview'
import { previewManagedAccountSwitch } from '../../../../../../shared/agent-accounts/managed-account-switch-preview'

const now = Date.now()

function PreviewFixture({
  unavailable = false,
  before = false
}: {
  unavailable?: boolean
  before?: boolean
}): React.JSX.Element {
  const ids = ['current', 'paused', 'spent', 'backup']
  const settings = getDefaultSettings('/fixtures')
  settings.codexManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: `/fixtures/${id}`,
    lastAuthenticatedAt: now - 60_000,
    createdAt: now - 60_000,
    updatedAt: now - 60_000
  }))
  settings.managedAccountDisplayNames = { codex: { backup: 'Personal' } }
  if (unavailable) {
    settings.accountCooldowns = { codex: { backup: now + 60 * 60_000 } }
  }
  const spent: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: now,
    weekly: null,
    session: {
      usedPercent: 100,
      resetsAt: now + 60 * 60_000,
      windowMinutes: 300,
      resetDescription: null
    },
    usageMetadata: { readingAccount: { accountId: 'spent', runtime: 'host', wslDistro: null } }
  }
  return (
    <div className="settings-view-shell @container/providers bg-background p-8 text-foreground">
      <SettingsGroup>
        <AutomaticAccountSwitchingSetting
          label="Switch accounts automatically"
          switching={{ enabled: true, save: async () => {} }}
        />
        {!before && (
          <>
            <AccountSwitchPreviewRow
              label="Codex switch preview"
              preview={previewCodexAccountSwitch({
                accounts: settings.codexManagedAccounts,
                order: ids,
                activeId: 'current',
                cooldowns: settings.accountCooldowns?.codex,
                observations: indexAccountUsageObservations(null, [
                  { accountId: 'spent', rateLimits: spent }
                ]),
                isPaused: (id) => id === 'paused',
                now
              })}
              name={(id) => (id === 'backup' ? 'Personal' : `${id}@example.test`)}
            />
            {([undefined, 'fableWeekly'] as const).map((modelWindow) => (
              <AccountSwitchPreviewRow
                key={modelWindow ?? 'claude'}
                label={modelWindow ? 'Claude Fable switch preview' : 'Claude switch preview'}
                preview={previewManagedAccountSwitch({
                  modelWindow,
                  accounts: settings.codexManagedAccounts.map((account) => ({
                    ...account,
                    host: true
                  })),
                  order: ids,
                  activeId: 'current',
                  cooldowns: { paused: now + 60 * 60_000 },
                  observations: indexAccountUsageObservations<ProviderRateLimits>(null, null),
                  isPaused: () => false,
                  now
                })}
                name={(id) => `claude-${id}@example.test`}
              />
            ))}
            <AntigravitySwitchPreviews
              state={{
                accounts: ids.map((id) => ({
                  id,
                  email: `agy-${id}@example.test`,
                  subject: id,
                  authMethod: 'google',
                  createdAt: now,
                  updatedAt: now
                })),
                currentAccount: null,
                activeAccountId: 'current',
                selectedAccountId: 'current',
                automaticSwitchSkipped: { spent: 'same-login' }
              }}
              readings={new Map()}
              cooldowns={{ 'paused:gemini': now + 60 * 60_000 }}
              pausedAccounts={{ isPaused: () => false, toggle: () => {} }}
            />
            {(['opencode', 'devin'] as const).map((provider) => (
              <ProfileSwitchPreviews
                key={provider}
                provider={provider}
                state={{
                  activeAccountId: 'current',
                  accounts: ['current', 'backup'].map((id) => ({
                    id,
                    label: id === 'current' ? 'Work' : 'Personal',
                    createdAt: now,
                    integrations: ['anthropic']
                  }))
                }}
                pausedAccounts={{ isPaused: () => false }}
                cooldowns={undefined}
              />
            ))}
          </>
        )}
      </SettingsGroup>
    </div>
  )
}

export const before = defineFixture({
  width: 680,
  render: () => <PreviewFixture before />
})

export const nextWithUnknownQuota = defineFixture({
  width: 680,
  render: () => <PreviewFixture />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-settings-group-disclosure] button')?.click()
  }
})

export const noEligibleBackup = defineFixture({
  ...nextWithUnknownQuota,
  width: 390,
  render: () => <PreviewFixture unavailable />
})
