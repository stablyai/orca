import type { useTranslate } from '@/i18n/use-translate'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { jsonObject, type CanvasStageKind } from './workflow-canvas-document'
import type { CanvasDiagnostic } from './workflow-canvas-graph'

type Translate = ReturnType<typeof useTranslate>

export function isCanvasCommandStage(stage: PipelineJsonObject) {
  return stage.kind === 'operation' && jsonObject(stage.target).namespace === 'workspace'
}

export function canvasStageLabel(
  kind: CanvasStageKind | undefined,
  t: Translate,
  stage?: PipelineJsonObject
) {
  switch (kind) {
    case 'model':
      return t('pipelines.canvas.modelStage', 'Agent')
    case 'operation':
      return stage && isCanvasCommandStage(stage)
        ? t('pipelines.command.stage', 'Command')
        : t('pipelines.canvas.operationStage', 'Operation')
    case 'parallel':
      return t('pipelines.canvas.parallelStage', 'Parallel')
    case 'foreach':
      return t('pipelines.canvas.foreachStage', 'For each')
    case undefined:
      return t('pipelines.canvas.unsupported', 'Unsupported')
  }
}

export function canvasDiagnosticLabel(code: CanvasDiagnostic['code'], t: Translate) {
  switch (code) {
    case 'stage-id':
      return t('pipelines.canvas.invalidStageId', 'Missing, invalid or duplicate stage ID')
    case 'entry':
      return t('pipelines.canvas.invalidEntry', 'Entry must reference a unique stage ID')
    case 'stage-shape':
      return t('pipelines.canvas.invalidStage', 'Stage does not match the workflow schema')
    case 'unsupported-stage':
      return t('pipelines.canvas.unsupportedStage', 'Unsupported stage kind')
    case 'parallel-shape':
      return t(
        'pipelines.canvas.invalidParallel',
        'Invalid parallel policy, child definition or branch keys'
      )
    case 'parallel-child':
      return t('pipelines.canvas.invalidChild', 'Child reference must point to a unique stage')
    case 'parallel-owner':
      return t(
        'pipelines.canvas.invalidChildOwner',
        'A parallel child must be a leaf owned by one group'
      )
    case 'edge-shape':
      return t('pipelines.canvas.invalidTransition', 'Transition does not match the edge schema')
    case 'edge-target':
      return t('pipelines.canvas.invalidDestination', 'Missing or invalid transition destination')
    case 'edge-id':
      return t('pipelines.canvas.duplicateTransition', 'Duplicate transition ID')
    case 'edge-order':
      return t(
        'pipelines.canvas.ambiguousTransition',
        'Ambiguous transition order. Move the unconditional edge to the end of its outcome.'
      )
    case 'edge-condition':
      return t(
        'pipelines.canvas.invalidFailureCondition',
        'A proved-failure transition cannot use a condition'
      )
    case 'unreachable':
      return t('pipelines.canvas.unreachable', 'Stage is unreachable from entry')
    case 'unbounded-cycle':
      return t(
        'pipelines.canvas.unboundedCycle',
        'Cycle requires positive stage and workflow visit limits'
      )
  }
}
