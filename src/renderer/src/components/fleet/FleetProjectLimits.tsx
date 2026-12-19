import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetProjectLimit } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { projectName } from './FleetLimitDialogs'
import type { FleetActions } from './use-fleet-actions'

/** Each project's cap on workers at once, with how many run now. */
export function FleetProjectLimits({
  projects,
  actions
}: {
  projects: FleetProjectLimit[]
  actions: FleetActions
}): React.JSX.Element | null {
  const t = useTranslate()
  if (projects.length === 0) {
    return null
  }
  return (
    <section className="rounded-lg border border-border p-3">
      <h3 className="mb-2 text-sm font-semibold">{t('fleet.projects.title', 'Project limits')}</h3>
      <ul className="space-y-1 text-xs">
        {projects.map((project) => (
          <li key={project.projectKey} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              {projectName(project.projectKey)}
              <span className="text-muted-foreground">
                {' · '}
                {t('fleet.host.workersOf', '{{n}} of {{max}}', {
                  n: project.running,
                  max: project.maxWorkers
                })}
              </span>
            </span>
            <Button variant="ghost" size="xs" onClick={() => actions.askProjectLimit(project)}>
              {t('fleet.action.edit', 'Edit…')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
