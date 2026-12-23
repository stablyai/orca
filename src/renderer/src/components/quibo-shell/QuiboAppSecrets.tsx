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
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectUpdateArgs } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { QuiboSecretsComputer } from './quibo-secrets-computer'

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
export function QuiboAppSecrets({
  repo,
  computer
}: {
  repo: Repo
  /** The repository's computer, as the app page names it. */
  computer: string
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const [provider, setProvider] = useState<SecretProviderDialogKind>(null)
  const { hooks, state } = useDeclaredHooks(repo)
  const hostId = getRepoExecutionHostId(repo)
  const { project, setups } = useMemo(() => {
    const projection = getProjectHostSetupProjectionFromState({
      repos,
      projects,
      projectHostSetups
    })
    const setup = projection.setups.find(
      (entry) => entry.repoId === repo.id && entry.hostId === hostId
    )
    return {
      project: projection.projects.find(({ id }) => id === setup?.projectId) ?? null,
      setups: projection.setups
    }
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
  const computers = new Set(
    setups
      .filter(
        (setup) =>
          setup.projectId === project.id && parseExecutionHostId(setup.hostId)?.kind !== 'ssh'
      )
      .map((setup) => setup.hostId)
  )
  return (
    <div className="max-w-3xl space-y-4">
      {repo.connectionId ? null : (
        <p data-testid="quibo-app-secrets-computer" className="text-xs">
          {t(
            'quibo.shell.apps.secrets.computer',
            'This repository is on {{computer}}, so its secrets open there.',
            { computer }
          )}
          {computers.size > 1
            ? ` ${t(
                'quibo.shell.apps.secrets.otherComputers',
                'A value is saved only on the computer chosen below. Adding or removing a secret changes the list on every computer with this app.'
              )}`
            : null}
        </p>
      )}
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
      <QuiboSecretsComputer hostId={hostId} setups={setups}>
        <ProjectSecretsSection
          project={project}
          yamlHooks={hooks}
          updateProject={updateProject}
          onRequestProviderSetup={setProvider}
          forceVisible
        />
      </QuiboSecretsComputer>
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
