import type React from 'react'
import { useMemo, useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import {
  QUIBO_KEPT_ENVIRONMENTS,
  type QuiboKeptEnvironment
} from '../../../../shared/quibo/organisation-secrets'
import type { Repo } from '../../../../shared/repository/repo-types'
import { QuiboAppDevelopmentSecrets } from './QuiboAppDevelopmentSecrets'
import { QuiboInheritedSecrets } from './QuiboInheritedSecrets'
import { QuiboSecretGroup } from './QuiboSecretGroup'
import { useQuiboSecretProblem } from './use-quibo-secret-problem'
import { useQuiboSecrets } from './use-quibo-secrets'

type AppSecretsProps = {
  repo: Repo
  /** Null without an organisation; the app then has Development secrets only. */
  orgName: string | null
  /** The repository's computer, as the app page names it. */
  computer: string
}
type ProjectProps = { project: Project; setups: readonly ProjectHostSetup[] }

/** The app's secrets by environment, with the organisation's that it inherits. */
export function QuiboAppSecrets(props: AppSecretsProps): React.JSX.Element {
  const t = useTranslate()
  const { repo, orgName } = props
  const repos = useAppStoreKey('repos')
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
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
  return (
    <div className="max-w-3xl">
      {orgName ? (
        <SecretsByEnvironment {...props} orgName={orgName} project={project} setups={setups} />
      ) : (
        <QuiboAppDevelopmentSecrets
          {...props}
          project={project}
          setups={setups}
          addedNames={[]}
          overridden={[]}
          heldBack={[]}
        />
      )}
    </div>
  )
}

function SecretsByEnvironment({
  repo,
  orgName,
  computer,
  project,
  setups
}: AppSecretsProps & ProjectProps & { orgName: string }): React.JSX.Element {
  const t = useTranslate()
  const [environment, setEnvironment] = useState<'development' | QuiboKeptEnvironment>(
    'development'
  )
  const target = getProjectSetupRuntimeTarget(getRepoExecutionHostId(repo))
  const reading = useQuiboSecrets(target, orgName, project.id)
  const describeProblem = useQuiboSecretProblem(computer)
  const { answer } = reading
  const ready = answer?.status === 'ready' ? answer : null
  const labels = {
    development: t('quibo.shell.secrets.development', 'Development'),
    staging: t('quibo.shell.secrets.staging', 'Staging'),
    production: t('quibo.shell.secrets.production', 'Production')
  }

  const content = (): React.JSX.Element | null => {
    if (!answer) {
      return (
        <DelayedLoadingStatus label={t('quibo.shell.apps.secrets.loading', 'Loading secrets…')} />
      )
    }
    if (environment === 'development') {
      return (
        <QuiboAppDevelopmentSecrets
          repo={repo}
          project={project}
          setups={setups}
          computer={computer}
          addedNames={ready?.app?.addedNames ?? []}
          overridden={ready?.app?.overridden ?? []}
          heldBack={ready?.app?.heldBack ?? []}
        />
      )
    }
    return ready?.app ? (
      <QuiboSecretGroup
        // A half-typed value must not follow the person to another environment.
        key={environment}
        title={labels[environment]}
        description={t(
          'quibo.shell.secrets.keptDescription',
          'Saved on {{computer}} only, sealed by its operating system. Terminals and agents never receive these.',
          { computer }
        )}
        addLabel={t('quibo.shell.secrets.add', 'Add secret')}
        place={{ orgName, app: { projectId: project.id, environment } }}
        target={target}
        computer={computer}
        secrets={ready.app[environment]}
        overriddenBy={ready.organisation}
        reading={reading}
        state={ready}
      />
    ) : null
  }

  return (
    <div className="space-y-4">
      <ToggleGroup
        type="single"
        size="xs"
        variant="outline"
        value={environment}
        onValueChange={(value) => {
          const kept = QUIBO_KEPT_ENVIRONMENTS.find((id) => id === value)
          // Radix sends an empty value when the chosen one is pressed again.
          if (kept || value === 'development') {
            setEnvironment(kept ?? 'development')
          }
        }}
        aria-label={t('quibo.shell.secrets.environment', 'Environment')}
      >
        {(['development', ...QUIBO_KEPT_ENVIRONMENTS] as const).map((id) => (
          <ToggleGroupItem key={id} value={id} data-testid={`quibo-secrets-${id}`}>
            {labels[id]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {content()}
      {ready?.app ? (
        <QuiboInheritedSecrets
          state={ready}
          ownNames={
            environment === 'development'
              ? ready.app.overridden
              : ready.app[environment].map(({ name }) => name)
          }
          development={environment === 'development'}
        />
      ) : null}
      {answer && answer.status !== 'ready' ? (
        <p role="status" className="text-xs text-status-warning-text">
          {describeProblem(answer)}
        </p>
      ) : null}
    </div>
  )
}
