// Cloud secrets › Project: each project on Orca Cloud sets its variables in its own settings (Project ›
// Secrets & environment, with Orca Cloud as the host, from #1000), so this tab links there instead of
// being a second editor. Values saved per repository before that stay below and still apply.
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { orcaCloudProjectIdOf } from '../../../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../../../shared/project/project-types'
import { SettingsScopePill } from '../host-scope/settings-scope-pill'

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
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {t(
          'cloudSecrets.projects.description',
          'A project on Orca Cloud sets its variables in its own settings, under Secrets & environment with Orca Cloud as the host.'
        )}
      </p>
      {linked.length === 0 ? (
        <p className="rounded-md border border-border/60 px-3 py-2.5 text-sm text-muted-foreground">
          {t(
            'cloudSecrets.projects.none',
            'No project runs on Orca Cloud yet. Turn it on in a project’s settings, under Orca Cloud.'
          )}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {linked.map((project) => (
            <li key={project.id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.name}</span>
              <SettingsScopePill scope={{ kind: 'project' }} />
              <Button variant="ghost" size="xs" onClick={() => openProjectSecrets(project.repoId)}>
                {t('cloudSecrets.projects.open', 'Open secrets')}
                <ArrowRight className="size-3" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
