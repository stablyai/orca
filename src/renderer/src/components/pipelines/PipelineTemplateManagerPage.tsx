import { useState } from 'react'
import { ArrowLeft, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { PipelineManagerHeader, type PipelineManagerSection } from './PipelineManagerHeader'
import { PipelineTemplateStarters } from './PipelineTemplateStarters'
import { PipelineTemplateLibrary, type TemplateLibraryItem } from './PipelineTemplateLibrary'
import { PipelineWorkflowAuthoring } from './PipelineWorkflowAuthoring'
import type { WorkflowDraftSourceKind } from './PipelineWorkflowDraftSource'
import {
  useWorkflowRequest,
  useWorkflowRuntime,
  type WorkflowDraftResult
} from './use-workflow-authoring'
import { PipelineOwnerRequests } from './PipelineOwnerRequests'
import { PipelineRetainedInputs } from './PipelineRetainedInputs'
import { callPipelineRpc } from './pipeline-api'
import { readWorkflowRelease, type WorkflowRelease } from './pipeline-workflow-catalog'
import { PipelineWorkflowRelease } from './PipelineWorkflowRelease'
import { useWorkflowLibrary } from './use-workflow-library'
import { retiredChecksMessage } from './workflow-publication-diagnostics'
type View = PipelineManagerSection | 'create' | 'workflow' | 'release'

export function PipelineTemplateManagerPage({
  projectId,
  projectPicker
}: {
  projectId: string
  projectPicker?: React.ReactNode
}) {
  const t = useTranslate()
  const { busy, failure, perform, clearFailure } = useWorkflowRequest()
  const [view, setView] = useState<View>('library')
  const [workflow, setWorkflow] = useState<{
    key: string
    initial?: WorkflowDraftResult
    source?: WorkflowDraftSourceKind
  }>()
  const [release, setRelease] = useState<WorkflowRelease>()
  const [query, setQuery] = useState('')
  const workflowRuntime = useWorkflowRuntime(true, projectId)
  const workflowLibrary = useWorkflowLibrary(projectId, workflowRuntime?.runtimeId)
  const action = (callback: () => Promise<unknown>, next?: View) => {
    void perform('open', async () => {
      await callback()
      if (next) {
        setView(next)
      }
    })
  }
  const section = view === 'requests' || view === 'recovery' ? view : 'library'
  function navigate(section: PipelineManagerSection) {
    clearFailure()
    setView(section)
    if (section === 'library') {
      void workflowLibrary.refresh()
    }
  }
  const items: TemplateLibraryItem[] = []
  if (workflowRuntime) {
    const runtimeId = workflowRuntime.runtimeId
    for (const draftId of workflowLibrary.drafts.draftIds) {
      items.push({
        key: `v3:draft:${draftId}`,
        title: draftId,
        kind: 'drafts',
        onOpen: () => {
          if (workflow?.key === draftId) {
            setView('workflow')
            return
          }
          action(async () => {
            const initial = await callPipelineRpc<WorkflowDraftResult>(
              'pipeline.v3.template.load',
              { projectId, draftId, expectedRuntimeId: runtimeId }
            )
            setWorkflow({ key: draftId, initial })
          }, 'workflow')
        }
      })
    }
    for (const item of workflowLibrary.versions.releases) {
      items.push({
        key: `v3:${item.digest}`,
        title: item.key.id,
        version: item.key.version,
        kind: 'versions',
        onOpen: () => {
          action(async () => setRelease(await readWorkflowRelease(item, runtimeId)), 'release')
        }
      })
    }
  }
  const matching = items.filter(({ title }) =>
    title.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  )
  const moreWorkflow = {
    draft: workflowLibrary.drafts.next,
    release: workflowLibrary.versions.next
  }
  const error = failure?.message
  const message = error?.includes('pipeline_check_stage_retired') ? retiredChecksMessage(t) : error
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <PipelineManagerHeader projectPicker={projectPicker} active={section} onSection={navigate} />
      <div
        className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto scrollbar-sleek p-5 @container"
        tabIndex={0}
        role="region"
        aria-label={t('pipelines.pageContent', 'Pipeline content')}
      >
        {message && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-3 whitespace-pre-wrap break-words text-sm text-destructive"
          >
            {message}
          </p>
        )}
        {Boolean(busy) && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('pipelines.loadingTemplate', 'Loading template or saving changes…')}
          </p>
        )}
        {view === 'library' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">
                {t('pipelines.library', 'Template library')}
              </h2>
              <Button disabled={Boolean(busy)} onClick={() => setView('create')}>
                <Plus />
                {t('pipelines.createTemplate', 'Create template')}
              </Button>
            </div>
            <Input
              aria-label={t('pipelines.findTemplate', 'Find a template')}
              placeholder={t('pipelines.findTemplate', 'Find a template')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <PipelineTemplateLibrary items={matching} busy={Boolean(busy)} />
            {workflowLibrary.error && (
              <p role="alert" className="text-sm text-destructive">
                {workflowLibrary.error}
              </p>
            )}
            {(moreWorkflow.draft || moreWorkflow.release) && (
              <Button
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void workflowLibrary.refresh(moreWorkflow)}
              >
                {t('pipelines.loadMoreTemplates', 'Load more templates')}
              </Button>
            )}
          </>
        )}
        {section === 'library' && view !== 'library' && (
          <Button variant="ghost" disabled={Boolean(busy)} onClick={() => navigate('library')}>
            <ArrowLeft />
            {t('pipelines.backToTemplates', 'Back to templates')}
          </Button>
        )}
        {workflow && workflowRuntime && (
          <div hidden={view !== 'workflow'}>
            <PipelineWorkflowAuthoring
              key={`${workflowRuntime.runtimeId}:${workflow.key}`}
              projectId={projectId}
              runtime={workflowRuntime}
              initial={workflow.initial}
              source={workflow.source}
            />
          </div>
        )}
        {view === 'release' && release && (
          <PipelineWorkflowRelease
            key={release.digest}
            release={release}
            runtime={workflowRuntime}
          />
        )}
        {view === 'create' && (
          <PipelineTemplateStarters
            disabled={Boolean(busy) || !workflowRuntime}
            onWorkflow={(source) => {
              setWorkflow({ key: createNonSecureContextUuid(), source })
              setView('workflow')
            }}
          />
        )}
        {view === 'requests' && (
          <PipelineOwnerRequests
            projectId={projectId}
            onResolved={() => void workflowLibrary.refresh()}
          />
        )}
        {view === 'recovery' && (
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">{t('pipelines.recovery', 'Recovery')}</h2>
            <p className="text-sm">
              {t(
                'pipelines.recoveryPurpose',
                'Recover text from unfinished edits or check an action whose result is unknown.'
              )}
            </p>
            <PipelineRetainedInputs />
          </section>
        )}
      </div>
    </div>
  )
}
