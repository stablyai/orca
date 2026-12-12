import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { AgentAccountPinSelect } from '@/components/provider-accounts/agent-account-pin/AgentAccountPinSelect'
import {
  agentAccountPinChoices,
  useHostAgentAccounts,
  type HostAgentAccounts
} from '@/components/provider-accounts/agent-account-pin/use-host-agent-accounts'
import {
  AGENT_ACCOUNT_PIN_LABELS,
  agentAccountPinField,
  type AgentAccountPinAgent,
  type AgentAccountPins
} from '../../../../../../shared/agent-accounts/agent-account-pin'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** The workspace's own Claude and Codex accounts, which win over its project's. */
export function WorktreeAccountField({
  host,
  projectPins,
  value,
  onChange,
  disabled
}: {
  host: { hostId: ExecutionHostId; path: string } | null
  projectPins: AgentAccountPins | undefined
  value: AgentAccountPins
  onChange: (agent: AgentAccountPinAgent, accountId: string | null) => void
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const claude = useHostAgentAccounts('claude', host)
  const codex = useHostAgentAccounts('codex', host)
  if (!claude?.choices.length && !codex?.choices.length) {
    return null
  }
  const row = (agent: AgentAccountPinAgent, accounts: HostAgentAccounts | null) => {
    if (!accounts?.choices.length) {
      return null
    }
    const field = agentAccountPinField(agent)
    const choices = agentAccountPinChoices(accounts)
    const projectAccount = choices.find((choice) => choice.id === projectPins?.[field])
    const inheritLabel = projectAccount
      ? t('accounts.pin.followProject', 'Project account ({{account}})', {
          account: projectAccount.label
        })
      : accounts.activeLabel
        ? t('accounts.pin.followActive', 'Active account ({{account}})', {
            account: accounts.activeLabel
          })
        : t('accounts.pin.followActiveDefault', 'Active account')
    return (
      <AgentAccountPinSelect
        label={AGENT_ACCOUNT_PIN_LABELS[agent]}
        inheritLabel={inheritLabel}
        choices={choices}
        value={value[field]}
        disabled={disabled}
        onChange={(accountId) => onChange(agent, accountId)}
      />
    )
  }
  return (
    <div className="space-y-2">
      <Label>{t('workspace.account.title', 'Account')}</Label>
      {row('claude', claude)}
      {row('codex', codex)}
      <p className="text-xs text-muted-foreground">
        {t(
          'workspace.account.help',
          'New Claude and Codex sessions in this workspace use this account instead of the project’s.'
        )}
      </p>
    </div>
  )
}
