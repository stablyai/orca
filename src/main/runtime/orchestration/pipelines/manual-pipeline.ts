import { listRuntimePipelines } from '../../pipelines/runtime-pipeline-catalog'
import { requestPipelineTrust } from './runtime-pipelines'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { PipelineRun } from '#shared/rpc-contract/pipelines/pipeline-params'
import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'
import { pipelineApproval } from '#shared/pipelines/pipeline-trust'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { newChatPermissionModeForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { preModeChatGetsFullAccess } from '#shared/agent-launch/permissions/pre-mode-chat-full-access'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { pipelineCoordinatorHandle } from './pipeline-mailbox-owner'
import { pipelineRuns } from './store/pipeline-store-client'
import { generateId } from '../db/generated-id'
import { pipelineDriver } from './pipeline-driver'
import { pipelineStageKind } from './pipeline-attempts'
import { isExecutableGateExpression } from './pipeline-gate'

type ManualPipelineParams = z.infer<typeof PipelineRun>
type PipelineStage = PipelineDefinition['stages'][number]

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message)
}

/** What this build can execute: one straight chain of agent, command and gate stages. */
function assertExecutableShape(definition: PipelineDefinition): void {
  if (definition.stages.some((stage) => stage.type === 'action')) {
    refuse('Pipeline actions (open-pr, watch-pr) are not available yet')
  }
  const unsupportedCheck = definition.stages
    .flatMap((stage) => (stage.type === 'gate' ? stage.auto : []))
    .find((expression) => !isExecutableGateExpression(expression))
  if (unsupportedCheck) {
    refuse(`Gate check is not available yet: ${unsupportedCheck}`)
  }
  if (definition.triggers?.some((trigger) => trigger !== 'manual')) {
    refuse('Automatic pipeline triggers are not available yet; use a manual definition')
  }
  if (definition.limits?.maxSpendUsd !== undefined) {
    refuse('Pipeline spend limits are not enforced yet; refusing to execute this definition')
  }
  const forks = definition.stages.some(
    (stage) =>
      stage.needs.length > 1 ||
      definition.stages.filter((child) => child.needs.includes(stage.id)).length > 1
  )
  if (forks || definition.stages.filter((stage) => !stage.needs.length).length !== 1) {
    refuse('Pipeline execution currently requires a single straight-line chain')
  }
}

function parsedInput(
  key: string,
  type: 'string' | 'number' | 'boolean',
  value: string | number | boolean
): string | number | boolean {
  const text = String(value)
  if (type === 'number') {
    if (text.trim() === '' || !Number.isFinite(Number(value))) {
      refuse(`Input ${key} must be a number`)
    }
    return Number(value)
  }
  if (type === 'boolean') {
    if (text !== 'true' && text !== 'false') {
      refuse(`Input ${key} must be true or false`)
    }
    return text === 'true'
  }
  return text
}

/** Writes each given or default input value into the snapshot the stages render from. */
function applyInputs(definition: PipelineDefinition, given: ManualPipelineParams['inputs']): void {
  for (const key of Object.keys(given ?? {})) {
    if (!Object.hasOwn(definition.inputs ?? {}, key)) {
      refuse(`Unknown pipeline input: ${key}`)
    }
  }
  for (const [key, input] of Object.entries(definition.inputs ?? {})) {
    const value = (given && Object.hasOwn(given, key) ? given[key] : undefined) ?? input.default
    if (value === undefined) {
      if (input.required) {
        refuse(`Missing pipeline input: ${key}`)
      }
      continue
    }
    input.default = parsedInput(key, input.type, value)
  }
}

function assertIndependentReview(
  definition: PipelineDefinition,
  stage: Extract<PipelineStage, { type: 'agent' }>
): void {
  if (stage.review?.independence === 'same-session') {
    refuse('Pipeline stages currently require fresh sessions')
  }
  if (stage.review?.independence !== 'different-agent') {
    return
  }
  const ancestors = [...stage.needs]
  while (ancestors.length) {
    const previous = definition.stages.find((candidate) => candidate.id === ancestors.pop())!
    if (previous.type === 'agent' && previous.agent === stage.agent) {
      refuse(`Stage ${stage.id} requires a different agent from ${previous.id}`)
    }
    ancestors.push(...previous.needs)
  }
}

/** Checks agent stages and lowers full access to the chat default unless it was approved. */
function prepareAgentStages(
  runtime: OrcaRuntimeService,
  definition: PipelineDefinition,
  fullAccessApproved: boolean
): void {
  const settings = runtime.parts.host.requireStore().getSettings()
  for (const stage of definition.stages) {
    if (stage.type !== 'agent') {
      continue
    }
    if (stage.output) {
      refuse('Structured pipeline result schemas are not available yet')
    }
    assertIndependentReview(definition, stage)
    if (
      stage.permission === 'full-access' &&
      isTuiAgent(stage.agent) &&
      !fullAccessApproved &&
      !preModeChatGetsFullAccess(stage.agent, settings, process.platform)
    ) {
      stage.permission = newChatPermissionModeForSettings(stage.agent, settings) ?? 'ask'
    }
  }
}

async function selectPipeline(runtime: OrcaRuntimeService, params: ManualPipelineParams) {
  const workspace = await runtime.parts.catalog.showManagedTerminalWorkspace(params.worktree)
  const repo = await runtime.showRepo(params.repo ?? `id:${workspace.repoId}`)
  if (workspace.repoId !== repo.id) {
    refuse('Pipeline worktree must belong to its repository')
  }
  const catalog = await listRuntimePipelines(runtime, `id:${repo.id}`)
  const entry = catalog.pipelines.find((candidate) => candidate.id === params.id)
  if (!entry) {
    refuse(`Pipeline not found: ${params.id}`)
  }
  if (!entry.validation.valid) {
    refuse(
      entry.validation.diagnostics
        .map((diagnostic) => `${diagnostic.path}: ${diagnostic.message}`)
        .join('\n')
    )
  }
  return { workspace, repo, entry, validation: entry.validation }
}

export async function prepareManualPipeline(
  runtime: OrcaRuntimeService,
  params: ManualPipelineParams
) {
  const { workspace, repo, entry, validation } = await selectPipeline(runtime, params)
  const { hash } = validation
  const definition: PipelineDefinition = structuredClone(validation.pipeline)
  assertExecutableShape(definition)
  if (params.startAt && !definition.stages.some((stage) => stage.id === params.startAt)) {
    refuse(`Unknown start stage: ${params.startAt}`)
  }
  if (
    isFolderRepo(repo) &&
    definition.stages.some((stage) => stage.type === 'agent' && stage.worktree !== 'current')
  ) {
    refuse('Folder workspaces support only worktree: current')
  }
  applyInputs(definition, params.inputs)
  const approval =
    entry.source === 'personal'
      ? { approved: true, fullAccess: false }
      : pipelineApproval(
          runtime.parts.commands.getUIState().trustedOrcaHooks,
          repo.id,
          definition.id,
          hash
        )
  prepareAgentStages(runtime, definition, approval.fullAccess)
  return { repo, workspace, entry, hash, definition, approved: approval.approved }
}

/** Stages from `startAt` on run; the ones before it are recorded as skipped. */
function stagesToSkip(definition: PipelineDefinition, startAt: string | undefined): Set<string> {
  if (!startAt) {
    return new Set()
  }
  const selected = new Set<string>()
  const select = (stageId: string): void => {
    if (selected.has(stageId)) {
      return
    }
    selected.add(stageId)
    for (const stage of definition.stages) {
      if (stage.needs.includes(stageId)) {
        select(stage.id)
      }
    }
  }
  select(startAt)
  return new Set(definition.stages.map((stage) => stage.id).filter((id) => !selected.has(id)))
}

export async function runManualPipeline(runtime: OrcaRuntimeService, params: ManualPipelineParams) {
  const prepared = await prepareManualPipeline(runtime, params)
  if (params.dryRun) {
    return {
      dryRun: true as const,
      approved: prepared.approved,
      hash: prepared.hash,
      definition: prepared.definition,
      worktreeId: prepared.workspace.id
    }
  }
  if (!prepared.approved) {
    requestPipelineTrust(runtime, {
      type: 'pipelineTrustRequested',
      repo: `id:${prepared.repo.id}`,
      pipelineId: params.id,
      hash: prepared.hash,
      definition: prepared.entry.validation.valid
        ? prepared.entry.validation.pipeline
        : prepared.definition
    })
    throw new OrchestrationError(
      'invalid_argument',
      `Pipeline ${params.id} is not trusted at hash ${prepared.hash}. Review and approve this version in Orca; the CLI cannot grant trust.`,
      {
        effectsApplied: false,
        pipelineTrust: { repoId: prepared.repo.id, pipelineId: params.id, hash: prepared.hash }
      }
    )
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const runs = pipelineRuns(db)
  // Open the pipeline store first, so an unusable pipelines.db refuses before any Run exists.
  await runs.activeRunIds()
  const coordinator = pipelineCoordinatorHandle(randomUUID())
  const orchestrationRun = db.runs.createRun({
    objective: prepared.definition.name,
    coordinatorHandle: coordinator,
    coordinatorPaneKey: coordinator
  })
  const skipped = stagesToSkip(prepared.definition, params.startAt)
  const run = await runs.createRun({
    run_id: orchestrationRun.id,
    pipeline_id: prepared.definition.id,
    source: prepared.entry.source === 'personal' ? 'user' : 'repo',
    def_hash: prepared.hash,
    def_snapshot: JSON.stringify(prepared.definition),
    repo_id: prepared.repo.id,
    worktree_id: prepared.workspace.id,
    stages: prepared.definition.stages.map((stage) => ({
      stageId: stage.id,
      taskId: generateId('task'),
      kind: pipelineStageKind(stage),
      skipped: skipped.has(stage.id)
    }))
  })
  void pipelineDriver(runtime, db).wake(run.run_id)
  return { runId: run.run_id, status: run.status }
}
