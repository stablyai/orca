import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ProjectSecretConnectorsSection,
  type SecretProviderDialogKind
} from '@/components/settings/repository/project/ProjectSecretConnectorsSection'
import { ProjectSecretsSection } from '@/components/settings/repository/project/ProjectSecretsSection'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { checkRuntimeHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { appStoreActions } from '@/store/actions'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ProjectUpdateArgs } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'

/** The secrets `orca.yaml` declares are part of the list, so it waits for that file. */
function useDeclaredHooks(repo: Repo): {
  hooks: OrcaHooks | null
  state: 'loading' | 'read' | 'unread'
} {
  const [read, setRead] = useState<{ hooks: OrcaHooks | null; failed: boolean } | null>(null)
  const { id } = repo
  const hostId = getRepoExecutionHostId(repo)
  useEffect(() => {
    let current = true
    checkRuntimeHooks(hostId, id, { background: true })
      .then(({ status, hooks, unavailable }) => ({
        hooks,
        failed: status === 'error' || unavailable !== undefined
      }))
      .catch(() => ({ hooks: null, failed: true }))
      .then((next) => current && setRead(next))
    return () => {
      current = false
    }
  }, [hostId, id])
  return { hooks: read?.hooks ?? null, state: !read ? 'loading' : read.failed ? 'unread' : 'read' }
}

/** Orca's own project secrets for the app. Values are written to the computer and never read back. */
export function QuiboAppSecrets({ repo }: { repo: Repo }): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const [provider, setProvider] = useState<SecretProviderDialogKind>(null)
  const { hooks, state } = useDeclaredHooks(repo)
  const hostId = getRepoExecutionHostId(repo)
  const project = useMemo(() => {
    const projection = getProjectHostSetupProjectionFromState({
      repos,
      projects,
      projectHostSetups
    })
    const setup = projection.setups.find(
      (entry) => entry.repoId === repo.id && entry.hostId === hostId
    )
    return projection.projects.find(({ id }) => id === setup?.projectId) ?? null
  }, [repos, projects, projectHostSetups, repo.id, hostId])
  const updateProject = useCallback(
    (projectId: string, updates: ProjectUpdateArgs['updates']) =>
      appStoreActions.updateProject(projectId, updates, hostId),
    [hostId]
  )

  if (!project) {
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          'quibo.shell.apps.secrets.noProject',
          'The project settings of this app are not loaded.'
        )}
      </p>
    )
  }
  if (state === 'loading') {
    return (
      <DelayedLoadingStatus label={t('quibo.shell.apps.secrets.loading', 'Loading secrets…')} />
    )
  }
  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-xs text-muted-foreground">
        {repo.connectionId
          ? t(
              'quibo.shell.apps.secrets.ssh',
              'Sessions of this app run over plain SSH and do not receive these secrets.'
            )
          : t(
              'quibo.shell.apps.secrets.delivery',
              "New terminals and agents in this app's workspaces receive these secrets. Ones that are already open keep what they started with."
            )}
      </p>
      {state === 'unread' ? (
        <p role="status" className="text-xs text-status-warning-text">
          {t(
            'quibo.shell.apps.secrets.fileUnread',
            'Could not read orca.yaml of this repository. Secrets it declares may be missing here.'
          )}
        </p>
      ) : null}
      <ProjectSecretsSection
        project={project}
        yamlHooks={hooks}
        updateProject={updateProject}
        onRequestProviderSetup={setProvider}
        forceVisible
      />
      <ProjectSecretConnectorsSection
        project={project}
        updateProject={updateProject}
        openProvider={provider}
        onOpenProviderChange={setProvider}
        forceVisible
      />
    </div>
  )
}
