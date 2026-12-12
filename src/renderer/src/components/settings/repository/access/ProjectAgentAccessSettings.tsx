import { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentAccessPolicy,
  ProjectAgentAccess
} from '../../../../../../shared/agent-accounts/access/agent-access-policy'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  AccountProjectLimitRow,
  UnavailableAccountLimitRow,
  type AccessAccount,
  type AccessProject
} from './AccountProjectLimitRow'

export type AccessAgent = {
  id: string
  label: string
  accounts?: readonly AccessAccount[]
  accountsLoading?: boolean
}

export function ProjectAgentAccessSettings({
  policy,
  projectId,
  projects,
  agents,
  disabled = false,
  onChange
}: {
  policy: AgentAccessPolicy
  projectId: string
  projects: readonly AccessProject[]
  agents: readonly AccessAgent[]
  disabled?: boolean
  onChange: (policy: AgentAccessPolicy) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const allowed = policy.projects[projectId]?.agents
  const unavailable = Object.entries(policy.accounts).flatMap(([provider, limits]) => {
    const agent = agents.find((item) => item.id === provider)
    return Object.entries(limits)
      .filter(([accountId]) => !agent?.accounts?.some((item) => item.id === accountId))
      .map(([accountId, selected]) => ({ agent, provider, accountId, selected }))
  })
  const setLimit = (agentId: string, accountId: string, selected?: string[]) => {
    const provider = { ...policy.accounts[agentId] }
    if (selected === undefined) {
      delete provider[accountId]
    } else {
      provider[accountId] = selected
    }
    const accounts = { ...policy.accounts }
    if (Object.keys(provider).length === 0) {
      delete accounts[agentId]
    } else {
      accounts[agentId] = provider
    }
    onChange({ ...policy, accounts })
  }
  const setAgents = (next: ProjectAgentAccess['agents']) => {
    const projects = { ...policy.projects }
    if (next === undefined) {
      delete projects[projectId]
    } else {
      projects[projectId] = { agents: next }
    }
    onChange({ ...policy, projects })
  }
  return (
    <div className="space-y-8">
      <SettingsGroup
        title={t('settings.project.agentAccess.title', 'Agent access')}
        description={t(
          'settings.project.agentAccess.description',
          'Choose which agents and saved accounts can start in this project. Its workspaces inherit these rules.'
        )}
      >
        <div data-settings-row="" className="flex items-center justify-between gap-3 py-3">
          <Label htmlFor={id}>
            {t('settings.project.agentAccess.restrictAgents', 'Restrict agents in this project')}
          </Label>
          <Switch
            id={id}
            checked={allowed !== undefined}
            disabled={disabled}
            onCheckedChange={(checked) =>
              setAgents(
                checked ? Object.fromEntries(agents.map((agent) => [agent.id, {}])) : undefined
              )
            }
          />
        </div>
        {allowed !== undefined
          ? agents.map((agent) => {
              const choice = allowed[agent.id]
              const accountIds = choice?.accountIds
              return (
                <div key={agent.id} data-settings-row="" className="space-y-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <Label variant="control">
                      <Checkbox
                        disabled={disabled}
                        checked={choice !== undefined}
                        onCheckedChange={(checked) => {
                          const next = { ...allowed }
                          if (checked) {
                            next[agent.id] = {}
                          } else {
                            delete next[agent.id]
                          }
                          setAgents(next)
                        }}
                      />
                      {agent.label}
                    </Label>
                    {choice && agent.accounts ? (
                      <Select
                        value={accountIds === undefined ? 'any' : 'selected'}
                        disabled={disabled}
                        onValueChange={(value) =>
                          setAgents({
                            ...allowed,
                            [agent.id]: value === 'any' ? {} : { accountIds: [] }
                          })
                        }
                      >
                        <SelectTrigger
                          className="w-44"
                          aria-label={t(
                            'settings.project.agentAccess.accountsFor',
                            'Accounts for {{agent}}',
                            { agent: agent.label }
                          )}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="any">
                            {t('settings.project.agentAccess.anyAccount', 'Any account')}
                          </SelectItem>
                          <SelectItem value="selected">
                            {t(
                              'settings.project.agentAccess.selectedAccounts',
                              'Selected accounts'
                            )}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    ) : null}
                  </div>
                  {choice && accountIds !== undefined ? (
                    <fieldset disabled={disabled} className="space-y-2">
                      <legend className="sr-only">
                        {t('settings.project.agentAccess.permittedAccounts', 'Permitted accounts')}
                      </legend>
                      {agent.accounts?.map((account) => (
                        <Label key={account.id} variant="control">
                          <Checkbox
                            checked={accountIds.includes(account.id)}
                            onCheckedChange={(checked) =>
                              setAgents({
                                ...allowed,
                                [agent.id]: {
                                  accountIds: checked
                                    ? [...accountIds, account.id]
                                    : accountIds.filter((value) => value !== account.id)
                                }
                              })
                            }
                          />
                          <span className="min-w-0 break-all">
                            {account.email}
                            {account.organization ? (
                              <span className="text-muted-foreground">
                                {' '}
                                · {account.organization}
                              </span>
                            ) : null}
                          </span>
                        </Label>
                      ))}
                      {accountIds.length === 0 ? (
                        <p className="text-xs text-muted-foreground">
                          {t(
                            'settings.project.agentAccess.noAccounts',
                            'Select a saved account to allow this agent to start.'
                          )}
                        </p>
                      ) : null}
                      {accountIds.some(
                        (value) => !agent.accounts?.some((account) => account.id === value)
                      ) ? (
                        <p className="text-xs text-muted-foreground">
                          {t(
                            'settings.project.agentAccess.unavailableAccounts',
                            'Some permitted accounts are unavailable on this host. Their restrictions are retained.'
                          )}
                        </p>
                      ) : null}
                    </fieldset>
                  ) : null}
                </div>
              )
            })
          : null}
        {allowed !== undefined && Object.keys(allowed).length === 0 ? (
          <p data-settings-row="" className="py-3 text-sm text-muted-foreground">
            {t('settings.project.agentAccess.noAgents', 'All agents are blocked in this project.')}
          </p>
        ) : null}
      </SettingsGroup>
      {unavailable.length > 0 || agents.some((agent) => agent.accounts?.length) ? (
        <SettingsGroup
          title={t('settings.project.agentAccess.accountLimits', 'Account project limits')}
          description={t(
            'settings.project.agentAccess.accountLimitsDescription',
            'A saved account can be shared by several projects. Restrict it here to prevent it from starting anywhere else. These limits apply across this host.'
          )}
        >
          {agents.flatMap((agent) =>
            (agent.accounts ?? []).map((account) => (
              <AccountProjectLimitRow
                key={`${agent.id}:${account.id}`}
                agentLabel={agent.label}
                account={account}
                projects={projects}
                projectId={projectId}
                disabled={disabled}
                selected={policy.accounts[agent.id]?.[account.id]}
                onChange={(selected) => setLimit(agent.id, account.id, selected)}
              />
            ))
          )}
          {unavailable.map(({ agent, provider, accountId, selected }) => (
            <UnavailableAccountLimitRow
              key={JSON.stringify([provider, accountId, selected, policy.revision])}
              agentLabel={agent?.label ?? provider}
              accountId={accountId}
              selected={selected}
              projects={projects}
              disabled={disabled}
              loading={agent?.accountsLoading === true}
              onClear={() => setLimit(provider, accountId)}
            />
          ))}
        </SettingsGroup>
      ) : null}
    </div>
  )
}
