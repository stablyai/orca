import { ArrowDownRight, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import {
  GROUPED_WORKFLOW_PROFILE,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { AUTOMATIC_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-native-profile'
import { workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  editCanvasPlan,
  editCanvasStage,
  jsonList,
  jsonObject,
  jsonString,
  newCanvasEdge,
  type CanvasDocument
} from './workflow-canvas-document'
import {
  canvasOperationPin,
  type CanvasArc,
  type CanvasNode,
  type CanvasSelection
} from './workflow-canvas-graph'
import {
  CanvasChoice,
  CanvasDisclosure,
  CanvasJsonField,
  CanvasTextField,
  canvasNumber
} from './PipelineCanvasFields'
import { PipelineCanvasEdgeInspector } from './PipelineCanvasEdgeInspector'
import {
  CanvasAgentResultFormat,
  CanvasModelFields,
  CanvasOperationFields
} from './PipelineCanvasStageFields'
import { PipelineDiagnosticDetails } from './PipelinePublicationStatus'
import { diagnosticField, type PipelineDiagnostic } from './pipeline-publication-diagnostics'
import { CanvasParallelFields } from './PipelineCanvasParallelFields'
import { PipelineCanvasCommandFields } from './PipelineCanvasCommandFields'
import { canvasStageLabel, isCanvasCommandStage } from './pipeline-canvas-labels'

export function PipelineCanvasInspector({
  id,
  canvas,
  nodes,
  node,
  edge,
  runtimeId,
  commandAvailable = false,
  disabled,
  invalid,
  issue,
  onEditJson,
  onRefine,
  onChange,
  onSelect
}: {
  id?: string
  canvas: CanvasDocument
  nodes: readonly CanvasNode[]
  node: CanvasNode
  edge?: number
  runtimeId?: string
  commandAvailable?: boolean
  disabled?: boolean
  invalid: readonly CanvasSelection[]
  issue?: PipelineDiagnostic
  onEditJson?: () => void
  onRefine?: (stageId: string) => void
  onChange: (text: string) => void
  onSelect: (selection?: CanvasSelection) => void
}) {
  const t = useTranslate()
  const stage = node.raw
  const command = isCanvasCommandStage(stage)
  const composition = [WORKFLOW_COMPOSITION_PROFILE.id, GROUPED_WORKFLOW_PROFILE.id].includes(
    String(canvas.document.compilerProfile)
  )
  const automatic = canvas.document.compilerProfile === AUTOMATIC_WORKFLOW_PROFILE
  const defaultAgentResult =
    composition || canvas.document.compilerProfile === WORKFLOW_COMMAND_PROFILE.id
      ? 'completion'
      : 'json'
  const edges = jsonList(stage.edges)
  const acceptance = jsonObject(stage.acceptance)
  const update = (data: PipelineJsonObject) => onChange(editCanvasStage(canvas, node.index, data))
  const children = new Map<string, string>()
  for (const candidate of nodes) {
    if (
      candidate.index !== node.index &&
      workflowId.safeParse(candidate.id).success &&
      (isCanvasCommandStage(candidate.raw) || candidate.kind === 'model')
    ) {
      children.set(candidate.id, candidate.id)
    }
  }
  const pin = canvasOperationPin(canvas, node.id)
  const field = diagnosticField(issue)
  const invalidEdges = new Set(
    invalid.filter(({ node: index }) => index === node.index).map(({ edge }) => edge)
  )
  const issueDetails = issue && (
    <PipelineDiagnosticDetails issue={issue} onEditJson={issue.path ? onEditJson : undefined} />
  )
  const uniqueId = Boolean(node.id) && nodes.filter(({ id }) => id === node.id).length === 1

  const transitions = (Array.isArray(stage.edges) || !Object.hasOwn(stage, 'edges')) && (
    <div className="space-y-1 border-y py-2">
      <h4 className="text-sm font-medium">{t('pipelines.canvas.transitions', 'Transitions')}</h4>
      {node.arcs.map((arc) => {
        const arcEdge = arc.edge
        return arcEdge === undefined ? (
          <p key={arc.key} className="break-words pl-2 text-xs text-muted-foreground">
            {arc.id} → {arc.targetLabel}
          </p>
        ) : (
          <Button
            key={arc.key}
            size="sm"
            variant={edge === arcEdge ? 'secondary' : 'ghost'}
            data-current={edge === arcEdge}
            aria-pressed={edge === arcEdge}
            aria-invalid={invalidEdges.has(arcEdge) || undefined}
            className="h-auto w-full justify-start whitespace-normal"
            onClick={() =>
              onSelect({ node: node.index, edge: edge === arcEdge ? undefined : arcEdge })
            }
          >
            <ArrowDownRight />
            <span
              className={cn(
                'min-w-0 text-left break-all',
                invalidEdges.has(arcEdge) && 'text-destructive'
              )}
            >
              {canvasArcLabel(arc, t)}
              {arc.condition && ` · ${t('pipelines.canvas.conditional', 'Conditional')}`}
            </span>
          </Button>
        )
      })}
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          const route = newCanvasEdge(`route-${createNonSecureContextUuid()}`, edges)
          const next = edges.slice()
          next.splice(route.index, 0, route.edge)
          update({ edges: next })
          onSelect({ node: node.index, edge: route.index, edgeId: route.edge.id })
        }}
      >
        <Plus /> {t('pipelines.canvas.addTransition', 'Add transition')}
      </Button>
    </div>
  )
  return (
    <aside
      id={id}
      className="min-w-0 space-y-3 rounded-md border bg-card p-3 text-card-foreground"
      aria-label={t('pipelines.canvas.inspector', 'Stage inspector')}
    >
      <header className="space-y-1">
        <h3 className="break-all font-mono text-sm font-semibold">
          {node.id || t('pipelines.canvas.missingId', 'Missing stage ID')}
        </h3>
        <p className="text-xs text-muted-foreground">{canvasStageLabel(node.kind, t, stage)}</p>
      </header>
      {issueDetails}
      {(!command || edge !== undefined) && transitions}
      {edge !== undefined && edge < edges.length ? (
        <PipelineCanvasEdgeInspector
          key={jsonString(jsonObject(edges[edge]).id)}
          node={node}
          index={edge}
          invalidField={field}
          nodes={nodes}
          onChange={update}
          onSelect={(index, edgeId) => onSelect({ node: node.index, edge: index, edgeId })}
        />
      ) : (
        <>
          {node.kind === 'model' && (
            <>
              <CanvasModelFields
                stage={stage}
                onChange={update}
                freshOnly={composition || automatic}
                allowIndependent
              />
              {automatic ||
              composition ||
              defaultAgentResult === 'completion' ||
              stage.resultMode !== undefined ? (
                <CanvasAgentResultFormat
                  stage={stage}
                  defaultMode={defaultAgentResult}
                  update={update}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'pipelines.canvas.agentFixedJsonAnswer',
                    'This execution profile requires a structured JSON response. Set its output schema under stage limits, schemas and bindings.'
                  )}
                </p>
              )}
            </>
          )}
          {command && uniqueId && (
            <PipelineCanvasCommandFields
              canvas={canvas}
              node={node}
              runtimeId={runtimeId}
              available={commandAvailable}
              disabled={disabled}
              onChange={onChange}
            />
          )}
          {command && uniqueId && onRefine && (
            <Button size="sm" variant="outline" onClick={() => onRefine(node.id)}>
              {t('pipelines.ai.refine', 'Refine with AI')}
            </Button>
          )}
          {node.kind === 'operation' && !command && uniqueId && (
            <CanvasOperationFields
              stage={stage}
              pin={pin}
              onChange={update}
              onPin={(data) =>
                onChange(
                  JSON.stringify({
                    ...canvas.document,
                    operations: {
                      ...jsonObject(canvas.document.operations),
                      [node.id]: { ...pin, ...data }
                    }
                  })
                )
              }
            />
          )}
          {(node.kind === 'parallel' || node.kind === 'foreach') && (
            <CanvasParallelFields
              kind={node.kind}
              stage={stage}
              childStages={[...children]}
              onChange={update}
            />
          )}
          {node.kind && (
            <>
              {!command && <OwnerGate acceptance={acceptance} update={update} />}
              <CanvasDisclosure
                label={t('pipelines.canvas.stageAdvanced', 'Stage limits, schemas and bindings')}
              >
                <CanvasTextField
                  label={t('pipelines.canvas.stageVisits', 'Stage visit limit')}
                  number
                  invalid={field === 'maxVisits'}
                  value={
                    typeof stage.maxVisits === 'number'
                      ? stage.maxVisits
                      : jsonString(stage.maxVisits)
                  }
                  help={t(
                    'pipelines.canvas.stageVisitsHelp',
                    'Defaults to one visit per run. Increase it for intentional loops.'
                  )}
                  onChange={(value) => update({ maxVisits: canvasNumber(value) })}
                />
                <CanvasJsonField
                  key={`input-schema:${JSON.stringify(stage.inputSchema)}`}
                  label={t('pipelines.canvas.inputSchema', 'Input schema')}
                  value={stage.inputSchema ?? null}
                  onChange={(inputSchema) => update({ inputSchema })}
                />
                <CanvasJsonField
                  key={`inputs:${JSON.stringify(stage.inputs)}`}
                  label={t('pipelines.canvas.bindings', 'Input bindings')}
                  value={stage.inputs ?? null}
                  onChange={(inputs) => update({ inputs })}
                />
                <CanvasJsonField
                  key={`output-schema:${JSON.stringify(stage.outputSchema)}`}
                  label={t('pipelines.canvas.outputSchema', 'Output schema')}
                  value={stage.outputSchema ?? null}
                  onChange={(outputSchema) => update({ outputSchema })}
                />
              </CanvasDisclosure>
            </>
          )}
          {command && transitions}
          <div className="flex flex-wrap gap-2">
            {uniqueId && canvas.plan.entryStageId !== node.id && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onChange(editCanvasPlan(canvas, { entryStageId: node.id }))}
              >
                {t('pipelines.canvas.setEntry', 'Set as entry')}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange(editCanvasStage(canvas, node.index, null))
                onSelect(undefined)
              }}
            >
              <Trash2 /> {t('pipelines.canvas.removeStage', 'Remove stage')}
            </Button>
          </div>
        </>
      )}
    </aside>
  )
}

function OwnerGate({
  acceptance,
  update
}: {
  acceptance: PipelineJsonObject
  update: (data: PipelineJsonObject) => void
}) {
  const t = useTranslate()
  return (
    <CanvasChoice
      label={t('pipelines.canvas.acceptance', 'Acceptance')}
      value={String(acceptance.ownerGate)}
      options={[
        ['true', t('pipelines.workflow.ownerRequired', 'Owner approval required')],
        ['false', t('pipelines.workflow.ownerNone', 'Automatic acceptance')]
      ]}
      help={t(
        'pipelines.canvas.acceptanceHelp',
        'Require owner approval to pause for review before accepting the result.'
      )}
      onChange={(value) => update({ acceptance: { ...acceptance, ownerGate: value === 'true' } })}
    />
  )
}

export function canvasArcLabel(arc: CanvasArc, t: ReturnType<typeof useTranslate>) {
  const label =
    arc.kind === 'accepted'
      ? t('pipelines.canvas.accepted', 'Accepted')
      : arc.kind === 'failed'
        ? t('pipelines.canvas.provedFailure', 'Proved failure')
        : t('pipelines.canvas.invalidOutcome', 'Invalid outcome')
  const target =
    arc.target === 'completed'
      ? t('pipelines.canvas.completed', 'End · completed')
      : arc.target === 'failed'
        ? t('pipelines.canvas.failed', 'End · failed')
        : arc.targetLabel || t('pipelines.canvas.noDestination', 'Missing destination')
  return `${label} → ${target}`
}
