import type { useTranslate } from '@/i18n/use-translate'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue, assertObjectSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { WorkflowPreviewResult } from '../../../../shared/pipelines/v3/workflow-preview'
import type { PipelineDiagnostic } from './pipeline-publication-diagnostics'
import type { CanvasNode } from './workflow-canvas-graph'

type Translate = ReturnType<typeof useTranslate>

export function workflowFallbackWarnings(
  preview: WorkflowPreviewResult | undefined,
  nodes: readonly CanvasNode[],
  t: Translate
): PipelineDiagnostic[] {
  if (!preview || !preview.stages.every(({ state }) => state === 'available')) {
    return []
  }
  return preview.plan.stages.flatMap((stage, node) => {
    const fallback = stage.edges.find(({ on, when }) => on === 'accepted' && !when)
    if (!fallback || nodes[node]?.id !== stage.id) {
      return []
    }
    const conditions = stage.edges.filter(({ when }) => when !== undefined)
    const [edge] = conditions
    if (
      !edge?.when ||
      conditions.length !== 1 ||
      encodePipelineJson(edge.to) === encodePipelineJson(fallback.to)
    ) {
      return []
    }
    const { $defs } = preview.plan
    const { properties, required } = assertObjectSchema(stage.outputSchema, $defs)
    const condition = edge.when
    const possibleFallback =
      !required.has(condition.key) ||
      (condition.op === 'eq' &&
        ['', 'other', 0, 1, -1, true, false, null].some((value) => {
          if (value === condition.value) {
            return false
          }
          try {
            assertDataValue(value, properties[condition.key], $defs)
            return true
          } catch {
            return false
          }
        }))
    if (!possibleFallback) {
      return []
    }
    const index = stage.edges.indexOf(edge)
    return [
      {
        message: t(
          'pipelines.canvas.fallbackWarning',
          'If this condition does not match, routing can take the fallback. Check that its destination handles the other results.'
        ),
        selection: { node, edge: index, edgeId: edge.id },
        path: ['plan', 'stages', node, 'edges', index, 'when']
      }
    ]
  })
}

export function workflowCompositionDiagnostic(
  message: string,
  nodes: readonly CanvasNode[],
  t: Translate
): PipelineDiagnostic | undefined {
  const [code, key, stageId] = message.split(' ')
  const stageReasons: Record<string, [string, string]> = {
    pipeline_composition_stage_visit_limit: [
      'maxVisits',
      t(
        'pipelines.canvas.oneVisitRequired',
        'Set this stage to one visit. Use a bounded For each to repeat work.'
      )
    ],
    pipeline_composition_command_owner_gate: [
      'acceptance',
      t(
        'pipelines.canvas.commandGateUnsupported',
        'The Command runtime requires automatic stage acceptance. Publishing the command still requires owner approval.'
      )
    ],
    pipeline_composition_missing_fallback: [
      'edges',
      t(
        'pipelines.canvas.missingAcceptedRoute',
        'Add an unconditional accepted transition so this stage has a defined route.'
      )
    ],
    pipeline_composition_agent_route_or_executor: [
      'edges',
      t(
        'pipelines.canvas.agentRouteRequired',
        'Use a fresh Agent session with one unconditional accepted transition to another stage or completion.'
      )
    ],
    pipeline_agent_requires_json_result: [
      'resultMode',
      t(
        'pipelines.canvas.agentResultRequired',
        'Select Structured JSON to produce the fields in the output schema.'
      )
    ],
    pipeline_native_agent_shape: [
      'edges',
      t(
        'pipelines.canvas.nativeAgentShape',
        'An Agent-only run requires one fresh Agent, owner approval, and one accepted transition to completion.'
      )
    ],
    pipeline_parallel_child_owner_gate: [
      'acceptance',
      t(
        'pipelines.canvas.parallelChildGate',
        'A Command branch is verified by its receipt. Enable owner review on the group to review its join.'
      )
    ],
    pipeline_parallel_item_budget: [
      'inputSchema',
      t(
        'pipelines.canvas.parallelItemBudget',
        'Set an item or branch limit of 32 or fewer and use concurrency of 32 or fewer.'
      )
    ],
    pipeline_parallel_entry_required: [
      'kind',
      t(
        'pipelines.canvas.parallelEntryRequired',
        'This runtime requires Parallel or For each as the entry stage.'
      )
    ],
    pipeline_parallel_stage_outside_join: [
      'kind',
      t(
        'pipelines.canvas.parallelOutsideJoin',
        'This stage is outside the group. This runtime runs one group and its child Commands.'
      )
    ],
    pipeline_parallel_agent_unavailable: [
      'kind',
      t(
        'pipelines.canvas.parallelAgentUnavailable',
        'This runtime cannot execute Agent branches or For each bodies. Choose a Command for this group.'
      )
    ],
    pipeline_parallel_child_invalid: [
      'kind',
      t('pipelines.canvas.invalidChildOwner', 'A parallel child must be a leaf owned by one group')
    ],
    pipeline_parallel_input_schema_invalid: [
      'inputSchema',
      t(
        'pipelines.canvas.parallelInputSchema',
        'The group input must provide a required value matching each child’s input schema.'
      )
    ],
    pipeline_parallel_output_schema_invalid: [
      'outputSchema',
      t(
        'pipelines.canvas.parallelOutputSchema',
        'The output schema must require a branches array whose items can contain every child result.'
      )
    ],
    pipeline_parallel_item_key_invalid: [
      'itemKey',
      t(
        'pipelines.canvas.parallelItemKey',
        'Choose a required string property of each item for its branch key.'
      )
    ],
    pipeline_foreach_requires_item_limit: [
      'inputSchema',
      t(
        'pipelines.canvas.forEachItemLimit',
        'Set maxItems on the array in the For each input schema to bound the number of iterations.'
      )
    ],
    pipeline_unreachable_stage: [
      'id',
      t('pipelines.canvas.unreachable', 'Stage is unreachable from entry')
    ]
  }
  const stageReason = stageReasons[code]
  if (stageReason || (code.startsWith('pipeline_binding_') && stageId)) {
    const node = nodes.find(({ id }) => id === (stageId ?? key))
    const [field, detail] = stageReason ?? [
      'inputs',
      t(
        'pipelines.canvas.bindingInvalid',
        'Check that the input binding has a reachable source and matches the input schema. {{detail}}',
        { detail: `${code} ${key}` }
      )
    ]
    return {
      message: detail,
      selection: node && { node: node.index },
      path: node && ['plan', 'stages', node.index, field]
    }
  }
  if (
    [
      'pipeline_composition_requires_acyclic_routes',
      'pipeline_composition_invalid_failure_edge',
      'pipeline_parallel_unsupported_edge'
    ].includes(code)
  ) {
    const arc = nodes
      .flatMap(({ arcs }) => arcs)
      .find(({ id, edge }) => id === key && edge !== undefined)
    const detail =
      code === 'pipeline_composition_requires_acyclic_routes'
        ? t(
            'pipelines.canvas.cyclicTransition',
            'This transition creates a cycle. Use a bounded For each to repeat work.'
          )
        : code === 'pipeline_parallel_unsupported_edge'
          ? t(
              'pipelines.canvas.parallelTransition',
              'Give the join one unconditional accepted route to a stage or completion. A failed join can only end the run.'
            )
          : t(
              'pipelines.canvas.unsupportedTransition',
              'This transition is unsupported by the selected runtime. Check the stage outcome and destination.'
            )
    return { message: detail, selection: arc && { node: arc.node, edge: arc.edge, edgeId: arc.id } }
  }
  return undefined
}
