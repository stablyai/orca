import { PipelineOperationJournal } from './v3/pipeline-operation-journal'
import { openParallelJournal, readParallelVisit } from './v3/pipeline-parallel-component'
import { workflowOperationCodec } from './v3/workflow-operation-host'
import { hostWorkflowOperationTemplatePorts } from './v3/workflow-operation-template-ports'
import {
  initializePipelineDecisionSchema,
  PipelineDecisionJournal
} from './v3/pipeline-decision-journal'
import {
  settleWorkflowOperationInJournal,
  writeWorkflowOperationReportInJournal,
  type WorkflowOperationReportWrite,
  type WorkflowOperationSettlement
} from './v3/workflow-operation-store'
import { createWebFixtureStore } from './v3/pipeline-web-fixture-store'
import type { ResourceAttempt } from '../../../shared/pipelines/v3/pipeline-v3-resource-contracts'
import type { OperationTargetPin } from '../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  commitLegacyPipelineRequest,
  createLegacyPipelineRun,
  listLegacyPipelineRuns,
  mutateLegacyPipelineRun,
  replayLegacyPipelineMutation
} from './pipeline-legacy-run'
import { PipelineCreationJournal } from './pipeline-creation-journal'
import { assertPipelineCreationCapacity } from './pipeline-creation-capacity'
import type { PipelineV2Run } from '../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../shared/pipelines/v2/pipeline-v2-mutations'
import { readPipelineV2HistoryContext } from './v2/pipeline-v2-history-context'
import { invalidatePipelineV2RawInput } from './v2/pipeline-v2-session-input-effect'
import { pipelineV2Fingerprint } from '../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import { openPipelineStoreFile, restrictPipelineStoreSidecars } from './pipeline-store-file'
import { applyInternalPipelineV2 } from './pipeline-store-v2-command'
import type { PipelineV2CheckEffect } from './v2/pipeline-v2-check-effect'
import type Database from '../../sqlite/sync-database'
import {
  PipelineCreate,
  type PipelineRun,
  type PipelineStage
} from '../../../shared/pipelines/pipeline-contracts'
import { pipelineDigest } from './pipeline-digest'
export { pipelineDigest } from './pipeline-digest'
import { assemblePipelineContext } from './pipeline-context'
import { PipelineV2Journal, type RunPrecondition } from './v2/pipeline-v2-journal'
import { PipelineV2EventJournal } from './v2/pipeline-v2-event-journal'
import { PipelineV2Templates } from './v2/pipeline-v2-templates'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import { publishPipelineV2Change } from './v2/pipeline-v2-events'
import { PipelineV2OwnerRequests } from './v2/pipeline-v2-owner-requests'
import { PipelineEffectJournal } from './pipeline-effect-journal'
import { initializeLegacyPipelineSchema } from './pipeline-store-schema'
import type { PipelineV2OwnerHistory } from './v2/pipeline-v2-owner-history'
import { PipelineResourceComponent } from './v3/pipeline-resource-component'
import { PipelineTriggerJournal } from './pipeline-trigger-journal'
import { WorkflowWorkspaceCreationJournal } from './v3/workflow-workspace-creation-journal'

export class PipelineStore {
  readonly templatesV2: PipelineV2Templates
  readonly templatesV3: PipelineV2Templates['workflows']
  readonly ownerRequestsV2: PipelineV2OwnerRequests
  readonly decisionsV2: PipelineV2OwnerHistory
  readonly resourcesV3: PipelineResourceComponent
  readonly triggerAdmissions: PipelineTriggerJournal
  readonly operationsV3: PipelineOperationJournal
  readonly parallelV3: ReturnType<typeof openParallelJournal>
  private readonly workflowDecisionsV3: PipelineDecisionJournal
  private readonly creations: PipelineCreationJournal<PipelineRun>
  private readonly v2Creations: PipelineCreationJournal<PipelineV2Run>
  readonly workflowWorkspaceCreations: WorkflowWorkspaceCreationJournal
  private readonly db: Database.Database
  private readonly v2: PipelineV2Journal
  private readonly eventStreamV2: PipelineV2EventJournal
  private readonly effects: PipelineEffectJournal
  readonly webFixtureV3 = createWebFixtureStore(
    () => ({
      run: (id) => this.getV2(id),
      resources: this.resourcesV3,
      operations: this.operationsV3
    }),
    (input, apply) => this.commitWorkflowOperation(input, apply)
  )

  constructor(
    file: string,
    private readonly publish?: (event: RuntimeClientEvent) => void
  ) {
    this.db = openPipelineStoreFile(file)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('busy_timeout = 5000')
    this.db.exec('SAVEPOINT pipeline_store_schema')
    try {
      initializeLegacyPipelineSchema(this.db)
      this.workflowWorkspaceCreations = new WorkflowWorkspaceCreationJournal(this.db)
      this.resourcesV3 = new PipelineResourceComponent(this.db)
      this.triggerAdmissions = new PipelineTriggerJournal(this.db)
      this.effects = new PipelineEffectJournal(this.db)
      this.v2 = new PipelineV2Journal(this.db, this.effects, readParallelVisit.bind(null, this.db))
      this.eventStreamV2 = new PipelineV2EventJournal(this.db, (id) => this.getV2(id))
      this.decisionsV2 = this.v2.decisions
      this.operationsV3 = new PipelineOperationJournal(this.db, workflowOperationCodec)
      this.parallelV3 = openParallelJournal(this.db, (id) => this.getV2(id), publish)
      initializePipelineDecisionSchema(this.db)
      this.workflowDecisionsV3 = new PipelineDecisionJournal(this.db)
      this.templatesV2 = new PipelineV2Templates(this.db, hostWorkflowOperationTemplatePorts())
      this.templatesV3 = this.templatesV2.workflows
      this.ownerRequestsV2 = new PipelineV2OwnerRequests(this.db)
      this.creations = new PipelineCreationJournal(
        this.db,
        'pipeline_creations',
        pipelineDigest,
        (id) => this.get(id)
      )
      this.v2Creations = new PipelineCreationJournal(
        this.db,
        'pipeline_creations_v2',
        pipelineV2Fingerprint,
        (id) => this.getV2(id),
        () => assertPipelineCreationCapacity(this.db)
      )
      this.db.exec('RELEASE pipeline_store_schema')
    } catch (error) {
      this.db.exec('ROLLBACK TO pipeline_store_schema')
      this.db.exec('RELEASE pipeline_store_schema')
      this.db.close()
      throw error
    }
    restrictPipelineStoreSidecars(file)
  }

  create(input: unknown): PipelineRun {
    const parsed = PipelineCreate.parse(input)
    return commitLegacyPipelineRequest(this.db, parsed.requestId, parsed, () =>
      createLegacyPipelineRun(this.db, parsed, (instanceId) => this.v2.bound(instanceId))
    )
  }

  get(id: string): PipelineRun {
    const row = this.db.prepare('SELECT data FROM pipeline_runs WHERE id = ?').get(id)
    if (!row || typeof row.data !== 'string') {
      throw new Error('pipeline_not_found')
    }
    return JSON.parse(row.data)
  }

  createV2(input: unknown) {
    const run = this.v2.create(input)
    publishPipelineV2Change(this.publish, run)
    return run
  }

  getV2(id: string) {
    return this.v2.get(id)
  }

  eventStreamSnapshotV2(input: Parameters<PipelineV2EventJournal['snapshot']>[0]) {
    return this.eventStreamV2.snapshot(input)
  }

  eventStreamPageV2(input: Parameters<PipelineV2EventJournal['page']>[0]) {
    return this.eventStreamV2.page(input)
  }

  workflowRoutesV3(scope: Parameters<PipelineDecisionJournal['history']>[0]) {
    return this.workflowDecisionsV3.history(scope)
  }

  historyContext(id: string, selector: Parameters<typeof readPipelineV2HistoryContext>[2]) {
    return readPipelineV2HistoryContext(this, this.getV2(id), selector)
  }

  observeRawInput(
    binding: Parameters<typeof invalidatePipelineV2RawInput>[1],
    input: Parameters<typeof invalidatePipelineV2RawInput>[2]
  ): void {
    invalidatePipelineV2RawInput(this, binding, input)
  }

  hasV2(id: string): boolean {
    return this.v2.has(id)
  }

  listV2() {
    return this.v2.list()
  }
  pageV2(projectId: string, cursor: number, limit: number) {
    return this.v2.page(projectId, cursor, limit)
  }

  pendingV2() {
    return this.v2.list(true)
  }

  commandV2(id: string, input: unknown, precondition?: RunPrecondition) {
    const run = this.v2.command(id, input, precondition)
    publishPipelineV2Change(this.publish, run)
    return run
  }

  settleWorkflowOperation(input: WorkflowOperationSettlement) {
    return this.commitWorkflowOperation(input, (current) =>
      settleWorkflowOperationInJournal(current, input, {
        templates: this.templatesV3,
        operations: this.operationsV3,
        decisions: this.workflowDecisionsV3,
        parallel: (runId, visitId) => readParallelVisit(this.db, runId, visitId)
      })
    )
  }

  private commitWorkflowOperation(
    input: WorkflowOperationSettlement,
    apply: (run: PipelineV2Run) => PipelineV2Run
  ) {
    const run = this.v2.settleWorkflowOperation(input, apply)
    publishPipelineV2Change(this.publish, run)
    return run
  }

  writeWorkflowOperationReport(input: WorkflowOperationReportWrite) {
    return writeWorkflowOperationReportInJournal(
      input,
      {
        run: (id) => this.getV2(id),
        resources: this.resourcesV3,
        operations: this.operationsV3,
        templates: this.templatesV3
      },
      process.env.ORCA_PIPELINE_FIXTURE_CONFIG
    )
  }

  workflowOperationClaim(owner: ResourceAttempt, target: OperationTargetPin) {
    const result = this.resourcesV3.journal.preflight(owner, target)
    return result?.code === 'acquired' ? result.claim : undefined
  }

  internalV2(id: string, command: PipelineV2Command, requestId?: string): PipelineV2Run {
    return applyInternalPipelineV2(this, id, command, requestId)
  }

  receiptV2(id: string, requestId: string) {
    return this.v2.receipt(id, requestId)
  }

  requestRunV2(requestId: string) {
    return this.v2.requestRun(requestId)
  }

  eventsV2(id: string, cursor = 0, limit = 50) {
    return this.v2.events(id, cursor, limit)
  }

  list(): PipelineRun[] {
    return listLegacyPipelineRuns(this.db, 'recent')
  }

  reserveCreation(id: string, input: unknown, snapshot?: unknown) {
    return this.creations.reserve(id, input, snapshot)
  }

  creation(id: string, input: unknown) {
    return this.creations.creation(id, input)
  }

  creationSnapshot(id: string): unknown {
    return this.creations.snapshot(id)
  }

  completeCreation(id: string, runId: string): void {
    this.creations.complete(id, runId)
  }

  reserveCreationV2(id: string, input: unknown, snapshot?: unknown) {
    return this.v2Creations.reserve(id, input, snapshot)
  }

  creationV2(id: string, input: unknown) {
    return this.v2Creations.creation(id, input)
  }

  creationSnapshotV2(id: string): unknown {
    return this.v2Creations.snapshot(id)
  }

  completeCreationV2(id: string, runId: string): void {
    this.v2Creations.complete(id, runId)
  }

  pending(): PipelineRun[] {
    return listLegacyPipelineRuns(this.db, 'pending')
  }

  command(id: string, input: unknown): PipelineRun {
    return mutateLegacyPipelineRun(this.db, id, input, () => this.get(id))
  }

  replay(id: string, input: unknown): PipelineRun | undefined {
    return replayLegacyPipelineMutation(this.db, id, input)
  }

  configureChecks(projectId: string, checks: unknown): void {
    this.db
      .prepare('INSERT OR REPLACE INTO pipeline_check_config (project_id, data) VALUES (?, ?)')
      .run(projectId, JSON.stringify(checks))
  }

  configuredChecks(projectId: string): unknown {
    const row = this.db
      .prepare('SELECT data FROM pipeline_check_config WHERE project_id = ?')
      .get(projectId)
    return row ? JSON.parse(String(row.data)) : []
  }

  context(id: string, stage: PipelineStage, artifactStage?: PipelineStage, artifactIndex?: number) {
    return assemblePipelineContext(this.get(id), stage, artifactStage, artifactIndex)
  }

  close(): void {
    this.db.close()
  }

  claimEffect(id: string): boolean {
    return this.effects.claim(id)
  }

  settleEffect(id: string, result: unknown): void {
    this.effects.settle(id, result)
  }

  completedCheckEffect(id: string): boolean {
    return this.effects.completedCheck(id)
  }

  settleCheckEffectV2(effect: PipelineV2CheckEffect): void {
    this.effects.settleCheck(effect)
  }

  checkEffectV2(invocationId: string) {
    return this.effects.checkReceipt(invocationId)
  }
  launchReceiptV2(invocationId: string) {
    return this.effects.launchReceipt(invocationId)
  }
}
