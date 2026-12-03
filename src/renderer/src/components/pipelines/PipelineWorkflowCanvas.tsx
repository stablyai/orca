import { useId, useImperativeHandle, useState, type Ref } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { WorkflowCompilerProfile } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  GROUPED_WORKFLOW_PROFILE,
  PARALLEL_WORKFLOW_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { AUTOMATIC_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-native-profile'
import { addCommandStage, appendCanvasStage } from './workflow-command-document'
import {
  editCanvasPlan,
  newCanvasStage,
  jsonObject,
  jsonString,
  type CanvasDocument,
  type CanvasStageKind
} from './workflow-canvas-document'
import type { projectWorkflowGraph, CanvasSelection } from './workflow-canvas-graph'
import {
  CanvasChoice,
  CanvasDisclosure,
  CanvasJsonField,
  CanvasTextField,
  canvasNumber
} from './PipelineCanvasFields'
import { PipelineCanvasRouteEditor } from './PipelineCanvasRouteEditor'
import { canvasPreferencesKey } from './pipeline-canvas-preferences'
import { PipelineCanvasInspector } from './PipelineCanvasInspector'
import { canvasStageLabel } from './pipeline-canvas-labels'

import { noPipelineDiagnostics, type PipelineDiagnostic } from './pipeline-publication-diagnostics'

const kinds = [
  'model',
  'operation',
  'parallel',
  'foreach'
] as const satisfies readonly CanvasStageKind[]
export type WorkflowCanvasNavigation = {
  selectDiagnostic: (issue: PipelineDiagnostic) => void
  selectStage: (stageId: string) => void
}

function WorkflowSettings({
  canvas,
  profiles,
  disabled,
  onChange
}: {
  canvas: CanvasDocument
  profiles: readonly WorkflowCompilerProfile[]
  disabled?: boolean
  onChange: (text: string) => void
}) {
  const t = useTranslate()
  return (
    <CanvasDisclosure label={t('pipelines.canvas.workflowSettings', 'Workflow settings')}>
      <p className="text-xs text-muted-foreground">
        {t(
          'pipelines.canvas.workflowSettingsHelp',
          'Set inputs for the whole run, outputs returned on completion, and execution limits.'
        )}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <CanvasJsonField
          key={JSON.stringify(canvas.plan.outputs)}
          label={t('pipelines.canvas.outputBindings', 'Run output bindings')}
          value={canvas.plan.outputs ?? null}
          help={t(
            'pipelines.canvas.outputBindingsHelp',
            'Choose which stage results the run returns.'
          )}
          onChange={(outputs) => onChange(editCanvasPlan(canvas, { outputs }))}
        />
        <CanvasTextField
          label={t('pipelines.canvas.workflowVisits', 'Workflow visit limit')}
          value={
            typeof canvas.plan.maxVisits === 'number'
              ? canvas.plan.maxVisits
              : jsonString(canvas.plan.maxVisits)
          }
          number
          help={t('pipelines.canvas.workflowVisitsHelp', 'Maximum total stage visits per run.')}
          onChange={(value) => onChange(editCanvasPlan(canvas, { maxVisits: canvasNumber(value) }))}
        />
      </div>
      <CanvasDisclosure
        label={t(
          'pipelines.canvas.workflowAdvanced',
          'Input and output schemas and execution profile'
        )}
      >
        <CanvasChoice
          label={t('pipelines.canvas.profile', 'Compiler profile')}
          value={jsonString(canvas.document.compilerProfile)}
          options={[
            [AUTOMATIC_WORKFLOW_PROFILE, t('pipelines.canvas.automaticProfile', 'Automatic')],
            ...profiles.map(({ id }) => [id, id] as const)
          ]}
          disabled={disabled}
          help={t(
            'pipelines.canvas.automaticProfileHelp',
            'Automatic chooses an execution configuration for the stages in this draft when you validate it.'
          )}
          onChange={(compilerProfile) =>
            onChange(JSON.stringify({ ...canvas.document, compilerProfile }))
          }
        />
        {(
          [
            ['inputSchema', t('pipelines.canvas.runInputSchema', 'Run input schema')],
            ['outputSchema', t('pipelines.canvas.runOutputSchema', 'Run output schema')],
            ['$defs', t('pipelines.canvas.defs', 'Shared schemas')]
          ] as const
        ).map(([key, label]) => (
          <CanvasJsonField
            key={`${key}:${JSON.stringify(canvas.plan[key])}`}
            label={label}
            value={canvas.plan[key] ?? null}
            onChange={(value) => onChange(editCanvasPlan(canvas, { [key]: value }))}
          />
        ))}
      </CanvasDisclosure>
    </CanvasDisclosure>
  )
}

export function PipelineWorkflowCanvas({
  ref,
  canvas,
  graph,
  mode,
  profiles,
  issues = noPipelineDiagnostics,
  availability = noPipelineDiagnostics,
  runtimeId,
  commandAvailable = false,
  disabled,
  onEditJson,
  onRefine,
  onChange
}: {
  ref?: Ref<WorkflowCanvasNavigation>
  canvas: CanvasDocument
  graph: ReturnType<typeof projectWorkflowGraph>
  mode: 'canvas' | 'form'
  profiles: readonly WorkflowCompilerProfile[]
  issues?: readonly PipelineDiagnostic[]
  availability?: readonly PipelineDiagnostic[]
  runtimeId?: string
  commandAvailable?: boolean
  disabled?: boolean
  onEditJson?: () => void
  onRefine?: (stageId: string) => void
  onChange: (text: string) => void
}) {
  const t = useTranslate()
  const id = useId()
  const [selected, setSelected] = useState<{
    stageId: string
    index: number
    edgeId?: string
    edgeIndex?: number
  }>()
  const [focused, setFocused] = useState<PipelineDiagnostic>()
  const { nodes, entry } = graph
  const invalid = issues.flatMap(({ selection }) => (selection ? [selection] : []))
  const activeIssue =
    focused &&
    [...issues, ...availability].some(
      (issue) =>
        issue.message === focused.message && issue.path?.join('.') === focused.path?.join('.')
    )
      ? focused
      : undefined
  const parallelAvailable = profiles.some(
    ({ id }) => id === PARALLEL_WORKFLOW_PROFILE.id || id === GROUPED_WORKFLOW_PROFILE.id
  )
  const selectedNode =
    selected &&
    (nodes[selected.index]?.id === selected.stageId
      ? nodes[selected.index]
      : nodes.find(({ id }) => id === selected.stageId))
  const node = selectedNode || nodes[entry ?? 0]
  const selectedArc =
    selectedNode?.arcs.find(
      (arc) =>
        arc.edge !== undefined && arc.id === selected?.edgeId && arc.edge === selected.edgeIndex
    ) ?? selectedNode?.arcs.find((arc) => arc.edge !== undefined && arc.id === selected?.edgeId)
  const selection = node && { node: node.index, edge: selectedArc?.edge }
  const pick = (target?: CanvasSelection) => {
    setFocused(undefined)
    const next = target && nodes[target.node]
    setSelected(
      target && next
        ? {
            stageId: next.id,
            index: next.index,
            edgeId:
              target.edgeId ??
              next.arcs.find((arc) => arc.edge !== undefined && arc.edge === target.edge)?.id,
            edgeIndex: target.edge
          }
        : undefined
    )
  }

  useImperativeHandle(ref, () => ({
    selectDiagnostic(issue) {
      pick(issue.selection)
      setFocused({ ...issue })
    },
    selectStage(stageId) {
      setFocused(undefined)
      setSelected({ stageId, index: nodes.findIndex(({ id }) => id === stageId) })
      requestAnimationFrame(() =>
        document.getElementById(`${id}-inspector`)?.scrollIntoView({ block: 'start' })
      )
    }
  }))

  function addStage(kind: CanvasStageKind) {
    const next = `${kind === 'operation' ? 'command' : kind}-${createNonSecureContextUuid()}`
    const stage = newCanvasStage(kind, next)
    const compilerProfile = Object.keys(jsonObject(canvas.document.operations)).length
      ? canvas.document.compilerProfile
      : AUTOMATIC_WORKFLOW_PROFILE
    onChange(
      kind === 'operation'
        ? addCommandStage(canvas, next, undefined, node?.id)
        : editCanvasPlan(
            { ...canvas, document: { ...canvas.document, compilerProfile } },
            appendCanvasStage(
              canvas,
              kind === 'model'
                ? { ...stage, resultMode: 'completion', acceptance: { ownerGate: true } }
                : stage,
              node?.id
            )
          )
    )
    setSelected({ stageId: next, index: nodes.length })
  }

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3" aria-labelledby={`${id}-heading`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${id}-heading`} className="text-sm font-semibold">
          {t('pipelines.canvas.potential', 'Potential routes')}
        </h3>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" disabled={disabled || nodes.length >= 64}>
              <Plus /> {t('pipelines.canvas.addStage', 'Add stage')} <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {kinds.map((kind) => (
              <DropdownMenuItem key={kind} onSelect={() => addStage(kind)}>
                {kind === 'operation'
                  ? t('pipelines.command.stage', 'Command')
                  : canvasStageLabel(kind, t)}
                {(kind === 'operation' && !commandAvailable) ||
                ((kind === 'parallel' || kind === 'foreach') && !parallelAvailable) ? (
                  <span className="ml-auto text-xs text-muted-foreground">
                    {t('pipelines.canvas.unavailableOnHost', 'Unavailable on this host')}
                  </span>
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <PipelineCanvasRouteEditor
        key={canvasPreferencesKey(canvas)}
        canvas={canvas}
        nodes={nodes}
        entry={entry}
        selection={selection}
        invalid={invalid}
        diagnosticSelection={activeIssue?.selection}
        mode={mode}
        disabled={disabled}
        emptyLabel={t('pipelines.canvas.empty', 'Add a stage to define the entry point.')}
        missingIdLabel={t('pipelines.canvas.missingId', 'Missing stage ID')}
        onSelect={pick}
        onChange={onChange}
      />
      {node && (
        <PipelineCanvasInspector
          key={node.key}
          id={`${id}-inspector`}
          canvas={canvas}
          nodes={nodes}
          node={node}
          edge={selection?.edge}
          runtimeId={runtimeId}
          commandAvailable={commandAvailable}
          disabled={disabled}
          invalid={invalid}
          issue={activeIssue}
          onEditJson={onEditJson}
          onRefine={onRefine}
          onChange={onChange}
          onSelect={pick}
        />
      )}
      <WorkflowSettings
        canvas={canvas}
        profiles={profiles}
        disabled={disabled}
        onChange={onChange}
      />
    </fieldset>
  )
}
