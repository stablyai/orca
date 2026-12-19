import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  AGENT_ACCOUNT_PIN_LABELS,
  agentAccountPinField,
  type AgentAccountPinAgent,
  type AgentAccountPinUpdates
} from '../../../../../shared/agent-accounts/agent-account-pin'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { AgentAccountPinSelect } from '../../provider-accounts/agent-account-pin/AgentAccountPinSelect'
import {
  agentAccountPinChoices,
  useHostAgentAccounts,
  type HostAgentAccounts
} from '../../provider-accounts/agent-account-pin/use-host-agent-accounts'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getRepositoryAgentAccountSearchEntry(
  t: Translate = translate
): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('settings.repository.agentAccount.title', 'Account'),
    description: t(
      'settings.repository.agentAccount.description',
      'New Claude and Codex terminals, chats, automations and workers in this project use this account, whatever account is active elsewhere. A workspace can choose its own in its details.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.repository.agentAccount.keywordAccount', 'account'),
      ...translateSearchKeyword('settings.repository.agentAccount.keywordClaude', 'claude'),
      ...translateSearchKeyword('settings.repository.agentAccount.keywordCodex', 'codex')
    ]
  }
}

function AgentRow({
  agent,
  accounts,
  repo,
  updateRepo
}: {
  agent: AgentAccountPinAgent
  accounts: HostAgentAccounts | null
  repo: Repo
  updateRepo: (repoId: string, updates: AgentAccountPinUpdates) => void | Promise<boolean>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [saveFailed, setSaveFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const field = agentAccountPinField(agent)
  // A pin to a removed account refuses launches, so its control stays to clear it.
  if (!accounts || (accounts.choices.length === 0 && !repo[field])) {
    return null
  }
  return (
    <div className="space-y-1">
      <AgentAccountPinSelect
        label={AGENT_ACCOUNT_PIN_LABELS[agent]}
        inheritLabel={
          accounts.activeLabel
            ? t('accounts.pin.followActive', 'Active account ({{account}})', {
                account: accounts.activeLabel
              })
            : t('accounts.pin.followActiveDefault', 'Active account')
        }
        choices={agentAccountPinChoices(accounts)}
        value={repo[field]}
        disabled={saving}
        onChange={(accountId) => {
          setSaveFailed(false)
          // Why: the row updates only when the host answers, so a second pick before then would be lost.
          setSaving(true)
          void Promise.resolve(updateRepo(repo.id, { [field]: accountId }))
            .then((saved) => setSaveFailed(saved === false))
            .catch(() => setSaveFailed(true))
            .finally(() => setSaving(false))
        }}
      />
      {saveFailed ? (
        <p className="text-xs text-destructive">
          {t(
            'settings.repository.agentAccount.saveFailed',
            "Couldn't save the account. The Orca on this project's host may need an update."
          )}
        </p>
      ) : null}
    </div>
  )
}

/** The Claude and Codex accounts a project's sessions launch under, saved on the project. */
export function RepositoryAgentAccountSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  updateRepo: (repoId: string, updates: AgentAccountPinUpdates) => void | Promise<boolean>
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getRepositoryAgentAccountSearchEntry(t)
  const host = { hostId: getRepoExecutionHostId(repo), path: repo.path }
  const claude = useHostAgentAccounts('claude', host)
  const codex = useHostAgentAccounts('codex', host)
  const none =
    !claude?.choices.length &&
    !codex?.choices.length &&
    !repo.claudeAccountId &&
    !repo.codexAccountId
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={[repo.displayName, ...(entry.keywords ?? [])]}
      className="space-y-3 py-3"
      forceVisible={forceVisible}
    >
      <div className="min-w-0 space-y-1">
        <div className="text-sm font-semibold">{entry.title}</div>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>
      <AgentRow agent="claude" accounts={claude} repo={repo} updateRepo={updateRepo} />
      <AgentRow agent="codex" accounts={codex} repo={repo} updateRepo={updateRepo} />
      {none ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.repository.agentAccount.none',
            'No saved Claude or Codex accounts this project can use. Add one in Settings → AI Provider Accounts on the computer that runs it. SSH and WSL projects use the sign-in on that machine.'
          )}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
