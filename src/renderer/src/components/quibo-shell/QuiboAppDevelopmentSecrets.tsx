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
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { QuiboSecretsComputer } from './quibo-secrets-computer'
import { useQuiboOverrideBadges } from './use-quibo-override-badges'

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
export function QuiboAppDevelopmentSecrets({
  repo,
  project,
  setups,
  computer,
  addedNames,
  overridden,
  heldBack
}: {
  repo: Repo
  project: Project
  setups: readonly ProjectHostSetup[]
  /** The repository's computer, as the app page names it. */
  computer: string
  /** Names Quibo added to pass on an organisation secret; they are not the app's own. */
  addedNames: readonly string[]
  overridden: readonly string[]
  /** The app's own credentials, kept away from its terminals and so not in Orca's list. */
  heldBack: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  const [provider, setProvider] = useState<SecretProviderDialogKind>(null)
  const { hooks, state } = useDeclaredHooks(repo)
  const hostId = getRepoExecutionHostId(repo)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const badges = useQuiboOverrideBadges(list, overridden)
  const addedKey = addedNames.join('\n')
  const ownProject = useMemo(() => {
    const added = new Set(addedKey.split('\n'))
    return {
      ...project,
      config: {
        ...project.config,
        secretDeclarations: project.config?.secretDeclarations?.filter(
          ({ name }) => !added.has(name)
        )
      }
    }
  }, [project, addedKey])
  const updateProject = useCallback(
    (projectId: string, updates: ProjectUpdateArgs['updates']) => {
      const next = updates.config?.secretDeclarations
      if (!next) {
        return appStoreActions.updateProject(projectId, updates, hostId)
      }
      // Orca's list did not show the names Quibo added, so it saves without them.
      const names = new Set(addedKey.split('\n'))
      const added = (project.config?.secretDeclarations ?? []).filter(
        ({ name }) => names.has(name) && !next.some((entry) => entry.name === name)
      )
      const config = { ...updates.config, secretDeclarations: [...next, ...added] }
      return appStoreActions.updateProject(projectId, { ...updates, config }, hostId)
    },
    [hostId, addedKey, project]
  )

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
    <div className="space-y-4">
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
        <div ref={setList}>
          <ProjectSecretsSection
            project={ownProject}
            yamlHooks={hooks}
            updateProject={updateProject}
            onRequestProviderSetup={setProvider}
            forceVisible
          />
        </div>
        {badges}
      </QuiboSecretsComputer>
      {heldBack.length > 0 ? (
        <p data-testid="quibo-app-held-back" className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.apps.secrets.heldBack',
            'Not given to terminals or agents, because this organisation keeps credentials away from them: {{names}}. Their values stay saved, and return to the list when that is turned off.',
            { names: heldBack.join(', ') }
          )}
        </p>
      ) : null}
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
