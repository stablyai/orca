import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  accountProvider,
  type AgentAccessPolicy
} from '../../../../../../shared/agent-accounts/access/agent-access-policy'
import { useAccountsPaneRoster } from '../../accounts/use-accounts-pane-roster'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ProjectAgentAccessSettings } from './ProjectAgentAccessSettings'
import { matchesSettingsSearch } from '../../search/settings-search'
import { projectAgentAccessSearch } from './project-agent-access-search'

const EMPTY_POLICY: AgentAccessPolicy = { projects: {}, accounts: {} }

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
  const localSettings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettingsOrThrow)
  const projects = useAppStore((state) => state.projects)
  const roster = useAccountsPaneRoster(environmentId)
  const detection = useDetectedAgents(
    environmentId ? { kind: 'runtime', environmentId } : { kind: 'local' },
    'all'
  )
  const [remote, setRemote] = useState<{ policy: AgentAccessPolicy; supported: boolean } | null>(
    null
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    const controller = new AbortController()
    void callRuntimeRpc<{ settings: Partial<GlobalSettings> & { hostSettingWrites?: string[] } }>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      { signal: controller.signal, timeoutMs: 15_000 }
    ).then(
      ({ settings }) => {
        if (!controller.signal.aborted) {
          setRemote({
            policy: settings.agentAccessPolicy ?? EMPTY_POLICY,
            supported: settings.hostSettingWrites?.includes('agentAccessPolicy') === true
          })
        }
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    )
    return () => controller.abort()
  }, [environmentId])
  const policy = environmentId ? remote?.policy : (localSettings?.agentAccessPolicy ?? EMPTY_POLICY)
  const seen = new Set<string>()
  const agents = getAgentCatalog()
    .filter((agent) => {
      const provider = accountProvider(agent.id)
      if (seen.has(provider)) {
        return false
      }
      const known =
        detection.detectedIds?.some((id) => accountProvider(id) === provider) ||
        policy?.projects[project.id]?.agents?.[provider] !== undefined ||
        (provider === 'claude' && roster.ownerClaudeAccounts.accounts.length > 0) ||
        (provider === 'codex' && roster.ownerCodexAccounts.accounts.length > 0)
      if (known) {
        seen.add(provider)
      }
      return known
    })
    .map((agent) => {
      const id = accountProvider(agent.id)
      return {
        id,
        label: agent.label,
        ...(id === 'claude'
          ? {
              accounts: roster.ownerClaudeAccounts.accounts.map((account) => ({
                id: account.id,
                email: account.email,
                organization: account.organizationName
              }))
            }
          : id === 'codex'
            ? {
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
  if (environmentId && remote && !remote.supported) {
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
      {policy ? (
        <ProjectAgentAccessSettings
          policy={policy}
          projectId={project.id}
          projects={choices}
          agents={agents}
          disabled={saving || detection.isLoading}
          onChange={(next) =>
            void saveAgentAccessPolicy(next, {
              environmentId,
              updateLocal: updateSettings,
              remoteSaved: (policy) => setRemote({ policy, supported: true }),
              saving: setSaving,
              error: setError
            })
          }
        />
      ) : (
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
        </p>
      ) : null}
    </div>
  )
}

async function saveAgentAccessPolicy(
  next: AgentAccessPolicy,
  host: {
    environmentId: string | null
    updateLocal: (updates: Partial<GlobalSettings>) => Promise<void>
    remoteSaved: (policy: AgentAccessPolicy) => void
    saving: (value: boolean) => void
    error: (message: string | null) => void
  }
): Promise<void> {
  host.saving(true)
  host.error(null)
  try {
    if (host.environmentId) {
      const { settings } = await callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
        { kind: 'environment', environmentId: host.environmentId },
        'settings.update',
        { agentAccessPolicy: next },
        { timeoutMs: 15_000 }
      )
      host.remoteSaved(settings.agentAccessPolicy ?? EMPTY_POLICY)
    } else {
      await host.updateLocal({ agentAccessPolicy: next })
    }
  } catch (cause) {
    host.error(cause instanceof Error ? cause.message : String(cause))
  } finally {
    host.saving(false)
  }
}
