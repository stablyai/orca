import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { CanvasChoice } from './PipelineCanvasFields'
import { PipelineTemplateManagerPage } from './PipelineTemplateManagerPage'

export default function PipelinesPage() {
  const t = useTranslate()
  const repos = useAppStore((state) => state.repos)
  const preferred = useAppStore((state) => state.pipelineProjectId)
  const choose = useAppStore((state) => state.openPipelinesPage)
  const close = useAppStore((state) => state.closePipelinesPage)
  const projects = repos.filter(
    (repo) =>
      !isFolderRepo(repo) && !isWslUncPath(repo.path) && getRepoExecutionHostId(repo) === 'local'
  )
  const project = projects.find(({ id }) => id === preferred) ?? projects[0]
  if (!project) {
    return (
      <main className="space-y-3 p-6">
        <h1 className="text-xl font-semibold">{t('pipelines.page', 'Pipelines')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('pipelines.pageNoProject', 'Add a local Git project to create workflows.')}
        </p>
        <Button variant="ghost" onClick={close}>
          {t('pipelines.close', 'Close')}
        </Button>
      </main>
    )
  }
  return (
    <main
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={t('pipelines.page', 'Pipelines')}
    >
      <PipelineTemplateManagerPage
        key={project.id}
        projectId={project.id}
        projectPicker={
          <CanvasChoice
            label={t('pipelines.pageProject', 'Project')}
            value={project.id}
            options={projects.map(({ id, displayName }) => [id, displayName])}
            onChange={choose}
          />
        }
      />
    </main>
  )
}
