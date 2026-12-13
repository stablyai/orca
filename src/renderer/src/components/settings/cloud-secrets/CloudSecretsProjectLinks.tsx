// Cloud secrets › Project: each project on Orca Cloud sets its variables in its own settings (Project ›
// Secrets & environment, with Orca Cloud as the host, from #1000), so this tab links there instead of
// being a second editor. Values saved per repository before that stay below and still apply.
import { FolderGit2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { orcaCloudProjectIdOf } from '../../../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../../../shared/project/project-types'
import { SettingsNavigationRow } from '../form-controls/SettingsNavigationRow'
import { SettingsGroup } from '../section-layout/SettingsGroup'

/** Where a project's secrets open: its settings page for a repository it has here. */
export function linkedProjectSecretTargets(
  projects: readonly Pick<Project, 'id' | 'displayName' | 'cloudTarget' | 'sourceRepoIds'>[],
  repoIds: ReadonlySet<string>
): { id: string; name: string; repoId: string }[] {
  return projects.flatMap((project) => {
    const repoId = project.sourceRepoIds.find((id) => repoIds.has(id))
    return orcaCloudProjectIdOf(project) && repoId
      ? [{ id: project.id, name: project.displayName, repoId }]
      : []
  })
}

function openProjectSecrets(repoId: string): void {
  const { openSettingsTarget } = useAppStore.getState()
  openSettingsTarget({ pane: 'repo', repoId, sectionId: 'project-secrets' })
}

export function CloudSecretsProjectLinks(): React.JSX.Element {
  const t = useTranslate()
  const projects = useAppStore((s) => s.projects)
  const repos = useAppStore((s) => s.repos)
  const linked = linkedProjectSecretTargets(projects ?? [], new Set(repos.map((repo) => repo.id)))
  // Upstream's group and navigation rows, the same as Project settings' hub.
  return (
    <SettingsGroup
      title={t('cloudSecrets.projects.title', 'Projects on Orca Cloud')}
      description={t(
        'cloudSecrets.projects.description',
        'A project on Orca Cloud sets its variables in its own settings, under Secrets & environment with Orca Cloud as the host.'
      )}
    >
      {linked.length === 0 ? (
        <p data-settings-row="" className="py-3 text-sm text-muted-foreground">
          {t(
            'cloudSecrets.projects.none',
            'No project runs on Orca Cloud yet. Turn it on in a project’s settings, under Orca Cloud.'
          )}
        </p>
      ) : (
        linked.map((project) => (
          <SettingsNavigationRow
            key={project.id}
            icon={<FolderGit2 className="size-4" />}
            title={project.name}
            value={t('cloudSecrets.projects.open', 'Open secrets')}
            onClick={() => openProjectSecrets(project.repoId)}
          />
        ))
      )}
    </SettingsGroup>
  )
}
