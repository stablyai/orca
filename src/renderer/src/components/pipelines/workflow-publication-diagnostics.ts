import type { useTranslate } from '@/i18n/use-translate'
import type { WorkflowPreviewResult } from '../../../../shared/pipelines/v3/workflow-preview'
import { canvasDiagnosticLabel, isCanvasCommandStage } from './pipeline-canvas-labels'
import { diagnosticFromIssue, type PipelineDiagnostic } from './pipeline-publication-diagnostics'
import type { CanvasDiagnostic, CanvasNode } from './workflow-canvas-graph'

import { workflowCompositionDiagnostic } from './workflow-composition-diagnostics'

type Translate = ReturnType<typeof useTranslate>

export function workflowDraftDiagnostics(
  draft: {
    graph?: { nodes: readonly CanvasNode[]; diagnostics: readonly CanvasDiagnostic[] }
    schemaIssues?: readonly { path: readonly PropertyKey[]; message: string }[]
    parseError?: string
    retired?: boolean
  },
  projectMismatch: boolean,
  t: Translate
): PipelineDiagnostic[] {
  if (draft.retired) {
    return [{ message: retiredChecksMessage(t), json: true }]
  }
  const schema = (draft.schemaIssues ?? []).map((issue) =>
    diagnosticFromIssue(issue, draft.graph?.nodes ?? [])
  )
  const graph = (draft.graph?.diagnostics ?? [])
    .filter(({ code }) => !schema.length || (code !== 'stage-shape' && code !== 'edge-shape'))
    .map((issue) => workflowGraphDiagnostic(issue, t))
  return [
    ...(draft.parseError ? [{ message: draft.parseError, json: true }] : []),
    ...(projectMismatch
      ? [
          {
            message: t('pipelines.canvas.projectMismatch', 'Draft belongs to another project.'),
            path: ['projectId'],
            json: true
          }
        ]
      : []),
    ...schema,
    ...graph
  ]
}

function workflowGraphDiagnostic(
  { code, selection, label }: CanvasDiagnostic,
  t: Translate
): PipelineDiagnostic {
  const fields: Partial<Record<CanvasDiagnostic['code'], string>> = {
    'stage-id': 'id',
    'unsupported-stage': 'kind',
    'edge-target': 'to',
    'edge-condition': 'when'
  }
  const field = fields[code]
  const path: PropertyKey[] = selection ? ['plan', 'stages', selection.node] : ['plan']
  if (selection?.edge !== undefined) {
    path.push('edges', selection.edge)
  }
  if (field || code === 'entry') {
    path.push(field ?? 'entryStageId')
  }
  return {
    message: [canvasDiagnosticLabel(code, t), label].filter(Boolean).join(' · '),
    selection,
    path,
    json: !selection
  }
}

export function workflowLaunchReason(reason: string, t: Translate) {
  switch (reason) {
    case 'pipeline_model_execution_unavailable':
      return t(
        'pipelines.workflow.modelExecutionUnavailable',
        'This runtime cannot execute model stages.'
      )
    case 'pipeline_model_unavailable':
      return t(
        'pipelines.publishStatus.launchModel',
        'The selected model is unavailable. Check the local agent and model settings before starting a run.'
      )
    case 'pipeline_operation_target_unavailable':
      return t(
        'pipelines.publishStatus.launchOperation',
        'The operation target could not be resolved. Check the installed operation and target configuration before starting a run.'
      )
    case 'pipeline_command_host_unsupported':
      return t(
        'pipelines.command.unavailable',
        'This host does not advertise workspace Command execution.'
      )
    case 'pipeline_command_program_unavailable':
    case 'pipeline_command_program_format':
      return t(
        'pipelines.command.invalidProgram',
        'The Command executable is unavailable or is not supported on this host.'
      )
    case 'pipeline_command_program_changed':
      return t(
        'pipelines.command.changedProgram',
        'The executable SHA-256 differs from the published pin.'
      )
    case 'pipeline_command_script_changed':
      return t(
        'pipelines.command.changedScript',
        'The script SHA-256 differs from the published pin.'
      )
    case 'pipeline_command_workspace_path':
    case 'pipeline_command_file_invalid':
      return t(
        'pipelines.command.invalidFile',
        'The pinned Command file or directory could not be verified in the selected workspace.'
      )
    case 'pipeline_parallel_native_execution_unavailable':
      return t(
        'pipelines.publishStatus.launchParallel',
        'This host cannot execute this parallel stage. Check the profile and host support before starting a run.'
      )
    default:
      return reason
  }
}

export function workflowLaunchDiagnostics(
  preview: WorkflowPreviewResult | undefined,
  nodes: readonly CanvasNode[],
  capability: string | undefined,
  t: Translate
): PipelineDiagnostic[] {
  const stages = (preview?.stages ?? []).flatMap((stage) => {
    if (stage.state === 'available') {
      return []
    }
    const node = nodes.find(({ id }) => id === stage.stageId)
    const command = preview?.commands?.[stage.stageId]
    const changedPin =
      stage.reason === 'pipeline_command_program_changed'
        ? command?.definition.program
        : stage.reason === 'pipeline_command_script_changed'
          ? command?.definition.script
          : undefined
    const reason =
      changedPin && !command?.reference
        ? t(
            'pipelines.command.refreshChangedPin',
            '{{path}} differs from its draft pin. Review the file and pin it again in the Command inspector.',
            { path: changedPin.path }
          )
        : workflowLaunchReason(stage.reason, t)
    return [
      {
        message: `${stage.stageId} · ${reason}`,
        selection: node && { node: node.index }
      }
    ]
  })
  if (capability) {
    return [
      {
        message: t(
          'pipelines.publishStatus.hostUnavailable',
          'Run unavailable on this host. Use a runtime with {{capability}} to start a run.',
          { capability }
        )
      },
      ...stages
    ]
  }
  return stages.length
    ? [
        {
          message: t(
            'pipelines.publishStatus.stageUnavailable',
            'The draft passed validation. Resolve these host requirements before starting a run.'
          )
        },
        ...stages
      ]
    : stages
}

export function workflowRequestDiagnostic(
  message: string,
  nodes: readonly CanvasNode[],
  t: Translate
): PipelineDiagnostic {
  const composition = workflowCompositionDiagnostic(message, nodes, t)
  if (composition) {
    return composition
  }
  if (message.startsWith('pipeline_command_')) {
    const [code, stageId] = message.split(' ')
    const node =
      nodes.find(({ id }) => id === stageId) ?? nodes.find(({ raw }) => isCanvasCommandStage(raw))
    return { message: workflowLaunchReason(code, t), selection: node && { node: node.index } }
  }
  const operation = /^pipeline_operation_manifest_unavailable (.+)$/.exec(message)
  if (operation) {
    const node = nodes.find(({ id }) => id === operation[1])
    return {
      message: t(
        'pipelines.publishStatus.manifestUnavailable',
        'The operation manifest for {{stage}} is unavailable. Check the manifest pin and the installed registry.',
        { stage: operation[1] }
      ),
      selection: node && { node: node.index }
    }
  }
  const condition =
    /^(pipeline_condition_key_unknown|pipeline_condition_operand_not_scalar|pipeline_condition_operand_not_integer|nullable_ge_operand) (.+)$/.exec(
      message
    )
  if (condition) {
    const arc = nodes
      .flatMap(({ arcs }) => arcs)
      .find(({ id, edge }) => edge !== undefined && id === condition[2])
    const edge = arc?.edge
    return {
      message: t(
        'pipelines.publishStatus.invalidCondition',
        'Check the condition’s output key and type against the stage’s output schema. {{detail}}',
        { detail: message }
      ),
      selection: arc && { node: arc.node, edge },
      path:
        arc && edge !== undefined ? ['plan', 'stages', arc.node, 'edges', edge, 'when'] : undefined
    }
  }
  if (message === 'pipeline_draft_revision_conflict') {
    return {
      message: t(
        'pipelines.publishStatus.reloadRevision',
        'The saved revision changed. Reload the saved draft before validating again.'
      )
    }
  }
  if (
    [
      'pipeline_preview_changed',
      'pipeline_preview_not_found',
      'pipeline_registry_snapshot_unavailable'
    ].includes(message)
  ) {
    return {
      message: t(
        'pipelines.publishStatus.previewChanged',
        'The preview is no longer current. Validate the saved draft again before publishing.'
      )
    }
  }
  if (
    message.startsWith('pipeline_contract_unsupported') ||
    message === 'pipeline_compiler_profile_unavailable'
  ) {
    return {
      message: t(
        'pipelines.publishStatus.compilerUnavailable',
        'This runtime could not validate the selected compiler profile. Check Workflow settings or use a runtime that supports the profile. {{detail}}',
        { detail: message }
      )
    }
  }
  return { message }
}

export function retiredChecksMessage(t: Translate) {
  return t(
    'pipelines.workflow.checkStageRetired',
    'This workflow uses retired project checks. Create a Command stage and configure its executable and arguments in the workflow editor.'
  )
}
