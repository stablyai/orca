import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { accountProvider } from '../../../../../../shared/agent-accounts/access/agent-access-policy'
import { useAccountsPaneRoster } from '../../accounts/use-accounts-pane-roster'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ProjectAgentAccessSettings } from './ProjectAgentAccessSettings'
import { matchesSettingsSearch } from '../../search/settings-search'
import { projectAgentAccessSearch } from './project-agent-access-search'

import { useAgentAccessPolicy } from './use-agent-access-policy'
import { Button } from '@/components/ui/button'

function environmentForRepo(repo: Repo): string | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime' ? host.environmentId : null
}

export function ProjectAgentAccessSection({
  repo,
  project,
  forceVisible = false
}: {
  repo: Repo
  project: Project | null
  forceVisible?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const search = useAppStore((state) => state.settingsSearchQuery)
  if (!project) {
    return null
  }
  if (!forceVisible && !matchesSettingsSearch(search, [projectAgentAccessSearch(t)])) {
    return null
  }
  if (getRepoRoutingConnectionId(repo) && !environmentForRepo(repo)) {
    return (
      <SettingsGroup title={t('settings.project.agentAccess.title', 'Agent access')}>
        <p className="py-3 text-sm text-muted-foreground">
          {t(
            'settings.project.agentAccess.sshUnavailable',
            'Manage this policy on the execution host through its paired Orca runtime.'
          )}
        </p>
      </SettingsGroup>
    )
  }
  return (
    <HostProjectAgentAccess
      key={`${environmentForRepo(repo) ?? 'local'}:${project.id}`}
      repo={repo}
      project={project}
    />
  )
}

function HostProjectAgentAccess({
  repo,
  project
}: {
  repo: Repo
  project: Project
}): React.JSX.Element {
  const t = useTranslate()
  const environmentId = environmentForRepo(repo)
  const projects = useAppStore((state) => state.projects)
  const roster = useAccountsPaneRoster(environmentId)
  const { policy, supported, saving, error, save, reload } = useAgentAccessPolicy(environmentId)
  const seen = new Set<string>()
  const agents = getAgentCatalog()
    .filter((agent) => {
      const provider = accountProvider(agent.id)
      if (seen.has(provider)) {
        return false
      }
      seen.add(provider)
      return true
    })
    .map((agent) => {
      const id = accountProvider(agent.id)
      return {
        id,
        label: agent.label,
        ...(id === 'claude'
          ? {
              accountsLoading: !roster.claudeAccountsLoaded,
              accounts: roster.ownerClaudeAccounts.accounts.map((account) => ({
                id: account.id,
                email: account.email,
                organization: account.organizationName
              }))
            }
          : id === 'codex'
            ? {
                accountsLoading: !roster.codexAccountsLoaded,
                accounts: roster.ownerCodexAccounts.accounts.map((account) => ({
                  id: account.id,
                  email: account.email,
                  organization: account.workspaceLabel
                }))
              }
            : {})
      }
    })
  const choices = [
    ...new Map(
      [project, ...projects].map((entry) => [entry.id, { id: entry.id, label: entry.displayName }])
    ).values()
  ]
  if (supported === false) {
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          'settings.project.agentAccess.updateHost',
          'Update this host to configure project agent access.'
        )}
      </p>
    )
  }
  return (
    <div className="space-y-3">
      {roster.rosterLoadFailed && (!roster.claudeAccountsLoaded || !roster.codexAccountsLoaded) ? (
        <p role="alert" className="text-sm text-destructive">
          {t(
            'auto.components.settings.AccountsPane.loadAccountsFailed',
            'Could not load provider accounts.'
          )}{' '}
          <Button type="button" variant="ghost" size="sm" onClick={roster.reloadRoster}>
            {t('common.retry', 'Retry')}
          </Button>
        </p>
      ) : null}
      {policy ? (
        <ProjectAgentAccessSettings
          policy={policy}
          projectId={project.id}
          projects={choices}
          agents={agents}
          disabled={saving}
          onChange={(next) => void save(next)}
        />
      ) : error ? null : (
        <p className="text-sm text-muted-foreground">
          {t('settings.project.agentAccess.loading', 'Loading agent access policy…')}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t(
            'settings.project.agentAccess.saveFailed',
            'Could not read or save the agent access policy.'
          )}{' '}
          {error}
          <Button type="button" variant="ghost" size="sm" onClick={reload}>
            {t('settings.project.agentAccess.reload', 'Reload policy')}
          </Button>
        </p>
      ) : null}
    </div>
  )
}
