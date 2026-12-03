import { useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { WorkflowPlan } from '../../../../shared/pipelines/v3/workflow-contract'
import { PipelineCanvasDiagram } from './PipelineCanvasDiagram'
import { canvasStageLabel } from './pipeline-canvas-labels'
import { projectCanvasDocument } from './workflow-canvas-document'
import { projectWorkflowGraph } from './workflow-canvas-graph'
import type { WorkflowRelease } from './pipeline-workflow-catalog'
import {
  WORKFLOW_COMMAND_CAPABILITY,
  isWorkflowCommandProfile
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { PipelineWorkflowRunControls } from './PipelineWorkflowRunControls'
import { workflowCapability, type WorkflowAuthoringRuntime } from './use-workflow-authoring'
import { PipelineCommandWorkspace, useCommandWorkspace } from './pipeline-command-workspace'
import { PipelinePublishedScript } from './PipelineCommandScriptPreview'

export function PipelineWorkflowRelease({
  release,
  runtime,
  available
}: {
  release: WorkflowRelease
  runtime?: WorkflowAuthoringRuntime
  available?: boolean
}) {
  const t = useTranslate()
  const { key, digest, plan } = release
  const command = isWorkflowCommandProfile(release.pins)
  const { operations: _operations, ...pins } = release.pins
  const profile = (runtime?.compilerProfiles ?? []).find(
    (profile) => encodePipelineJson(profile.pins) === encodePipelineJson(pins)
  )
  const hostAvailable = Boolean(
    runtime &&
    profile &&
    !workflowCapability(runtime, plan, profile.id) &&
    (!command || runtime.execution?.[WORKFLOW_COMMAND_CAPABILITY] === 1)
  )
  const canStart = hostAvailable && (command || available !== false)
  const openComposer = useAppStore((state) => state.openModal)
  const workspace = useCommandWorkspace(
    { projectId: key.projectId, expectedRuntimeId: runtime?.runtimeId ?? '' },
    digest,
    Boolean(runtime?.execution?.[WORKFLOW_COMMAND_CAPABILITY])
  )
  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold break-all">{key.id}</h2>
        {canStart && (
          <Button
            onClick={() => openComposer('new-workspace-composer', { initialRepoId: key.projectId })}
          >
            {t('pipelines.newWorkspace', 'New workspace')}
          </Button>
        )}
      </header>
      <PipelineCommandWorkspace.Provider value={workspace}>
        <PublishedWorkflowGraph plan={plan} commands={release.commands} />
      </PipelineCommandWorkspace.Provider>
      {command && (
        <p className="text-sm text-muted-foreground">
          {canStart
            ? t(
                'pipelines.command.runHelp',
                'Create a workspace normally, then select it here and start this published version. The command runs with your local user’s permissions.'
              )
            : t(
                'pipelines.command.unavailable',
                'This host does not advertise workspace Command execution.'
              )}
        </p>
      )}
      {runtime && (command || canStart) && (
        <PipelineWorkflowRunControls
          release={release}
          projectId={key.projectId}
          runtimeId={runtime.runtimeId}
          available={canStart}
        />
      )}
      <details className="space-y-2 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          {t('pipelines.technicalDetails', 'Technical details')}
        </summary>
        <dl className="space-y-1 text-xs">
          <dt>{t('pipelines.workflow.releaseId', 'Release ID')}</dt>
          <dd className="break-all font-mono">
            {key.id} · {key.version}
          </dd>
          <dt>{t('pipelines.workflow.digest', 'Digest')}</dt>
          <dd className="break-all font-mono">{digest}</dd>
        </dl>
        {release.commands && (
          <pre className="max-h-80 overflow-auto scrollbar-sleek whitespace-pre-wrap break-all font-mono text-xs">
            {JSON.stringify(release.commands, null, 2)}
          </pre>
        )}
      </details>
    </section>
  )
}

function PublishedWorkflowGraph({
  plan,
  commands
}: {
  plan: WorkflowPlan
  commands: WorkflowRelease['commands']
}) {
  const t = useTranslate()
  const [selection, setSelection] = useState<number>()
  const graph = useMemo(() => {
    const canvas = projectCanvasDocument({ plan })
    return canvas && projectWorkflowGraph(canvas)
  }, [plan])
  if (!graph) {
    return null
  }
  const selected = selection ?? graph.entry ?? 0
  const node = graph.nodes[selected]
  const stage = plan.stages[selected]
  const definition = stage && commands?.[stage.id]?.definition
  return (
    <div className="min-w-0 space-y-3">
      <PipelineCanvasDiagram
        nodes={graph.nodes}
        entry={graph.entry}
        selection={{ node: selected }}
        onSelect={({ node }) => setSelection(node)}
      />
      {stage && (
        <aside
          className="min-w-0 space-y-2 rounded-md border bg-card p-3 text-card-foreground"
          aria-label={t('pipelines.canvas.inspector', 'Stage inspector')}
        >
          <h3 className="text-sm font-semibold break-all">{stage.id}</h3>
          <p className="text-xs text-muted-foreground">
            {canvasStageLabel(node.kind, t, node.raw)}
          </p>
          {stage.kind === 'model' && (
            <>
              <p className="whitespace-pre-wrap break-words text-sm">{stage.prompt}</p>
              <p className="text-xs text-muted-foreground">
                {stage.executor.agent} ·{' '}
                {stage.executor.model.kind === 'explicit'
                  ? stage.executor.model.id
                  : t('pipelines.canvas.defaultModel', 'Host default')}
              </p>
            </>
          )}
          {definition && <PipelinePublishedScript pin={definition.script} />}
          {stage.acceptance.ownerGate && (
            <p className="text-sm">
              {t('pipelines.workflow.ownerRequired', 'Owner approval required')}
            </p>
          )}
          <ul className="space-y-1 text-xs">
            {node.arcs.map((arc) => (
              <li key={arc.key} className="break-words">
                {arc.id} → {arc.targetLabel}
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  )
}
