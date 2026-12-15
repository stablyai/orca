import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderClaudeAccountsSection } from './accounts-pane-claude-section'

const day = Date.UTC(2026, 10, 27)
const saved = { authMethod: 'subscription-oauth', managedAuthRuntime: 'host' } as const
const times = { createdAt: day, updatedAt: day, lastAuthenticatedAt: day }

// Config folders as Orca reports them: default, chosen, and chosen but missing.
const claudeAccounts: ClaudeRateLimitAccountsState = {
  accounts: [
    { id: 'work', email: 'work@example.com', ...saved, ...times, configDir: '~/.claude' },
    {
      id: 'personal',
      email: 'me@example.com',
      displayName: 'Personal',
      ...saved,
      ...times,
      configDir: '~/.claude-personal',
      configDirChosen: true
    },
    {
      id: 'old',
      email: 'old@example.com',
      ...saved,
      ...times,
      configDir: '~/.claude-old',
      configDirChosen: true,
      configDirProblem: 'missing'
    }
  ],
  activeAccountId: 'work',
  systemDefaultEmail: 'me@example.com',
  systemDefaultConfigDir: '~/.claude-personal',
  systemDefaultConfigDirChosen: true
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fixture model with only the fields the Claude section reads.
const model = {
  settings: getDefaultSettings('/fixture'),
  accountOrder: { value: {}, save: () => {} },
  accountOwner: { kind: 'local' },
  updateSettings: () => {},
  searchQuery: '',
  isRemoteAccountScope: false,
  accountRuntime: { runtime: 'host', label: 'This device' },
  accountRuntimeSentenceLabel: 'this device',
  accountRuntimeUnavailable: false,
  accountVisibilityOptions: { remoteOwner: false, ownerPlatform: 'darwin' },
  claudeAccounts,
  claudeAction: 'idle',
  visibleClaudeAccounts: claudeAccounts.accounts,
  systemClaudeActive: false,
  wslCapabilitiesLoading: false,
  claudeAccountUsage: new Map(),
  renamingAccountKeys: new Set<string>(),
  renameTarget: null,
  renameAccount: async () => {},
  runClaudeAccountAction: async () => {},
  setRemoveClaudeTarget: () => {},
  setRenameTarget: () => {}
} as unknown as AccountsPaneSectionModel

export const configFolders = defineFixture({
  width: 640,
  render: () => (
    <div className="settings-view-shell bg-background p-4 text-foreground">
      {renderClaudeAccountsSection(model)}
    </div>
  )
})

export const configFoldersNarrow = defineFixture({
  width: 360,
  render: () => (
    <div className="settings-view-shell bg-background p-4 text-foreground">
      {renderClaudeAccountsSection(model)}
    </div>
  )
})
