import {
  applyParallelAttemptMutation,
  type ParallelAttemptMutation
} from './pipeline-parallel-attempt-state'
import type Database from '../../../sqlite/sync-database'
import {
  ParallelBranchResult,
  type ParallelBranchPin,
  ParallelScope,
  ParallelStageExtension,
  ParallelUnknownDisposition,
  ParallelWorkspaceBinding,
  type ParallelBranchSelector
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { ParallelFactJournal } from './pipeline-parallel-facts'
import { verifyParallelPin, type ParallelEncode } from './pipeline-parallel-inputs'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import {
  reserveParallelBranches,
  syncParallelBranches,
  type ParallelAttempt,
  type ParallelBranch,
  type ParallelCommandBinding,
  type ParallelRunFence,
  type ParallelState
} from './pipeline-parallel-state'
import {
  assertParallelWorkspace,
  commandBindingMatches,
  assertParallelJournalOwner
} from './pipeline-parallel-authority'

export class PipelineParallelJournal {
  private readonly branchFacts: ParallelFactJournal
  private changedRunId?: string

  constructor(
    private readonly db: Database.Database,
    private readonly encode: ParallelEncode,
    private readonly readNativeRun?: (id: string) => PipelineV2Run,
    private readonly publishChange?: (id: string) => void
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pipeline_parallel_visits (
        run_id TEXT NOT NULL,
        visit_id TEXT NOT NULL,
        state TEXT NOT NULL,
        PRIMARY KEY (run_id, visit_id)
      );

    `)
    this.branchFacts = new ParallelFactJournal(db, encode)
  }

  read(scope: ParallelScope): ParallelState | undefined {
    const state = readParallelVisit(this.db, scope.runId, scope.visitId)
    if (!state) {
      return undefined
    }
    if (this.encode(state.scope) !== this.encode(scope)) {
      throw new Error('pipeline_parallel_scope_changed')
    }
    return state
  }

  receipt(selector: ParallelBranchSelector): ParallelAttempt | undefined {
    return this.branchFacts.receipt(selector)
  }

  sync(
    scope: ParallelScope,
    plan: ParallelStageExtension,
    pins: ParallelBranchPin[],
    expectedRevision: number,
    fence?: ParallelRunFence
  ): ParallelState {
    scope = ParallelScope.parse(scope)
    plan = ParallelStageExtension.parse(plan)
    return this.transaction(() => {
      const owner = this.assertOwner(scope, fence)
      const state = this.read(scope) ?? {
        scope,
        plan,
        revision: 0,
        branches: [],
        ...(owner ? { owner } : {})
      }
      if (this.encode(state.owner ?? null) !== this.encode(owner ?? null)) {
        throw new Error('pipeline_parallel_owner_changed')
      }
      if (this.encode(state.plan) !== this.encode(plan)) {
        throw new Error('pipeline_parallel_plan_changed')
      }
      const desired = new Map(
        pins.map((pin) => [pin.key, verifyParallelPin(this.encode, plan, pin)])
      )
      if (desired.size !== pins.length) {
        throw new Error('pipeline_parallel_duplicate_key')
      }
      if (plan.kind === 'parallel' && desired.size !== plan.branches.length) {
        throw new Error('pipeline_parallel_input_missing')
      }
      const { next, changed } = syncParallelBranches(state, desired)
      if (state.revision > 0 && changed.length === 0) {
        return state
      }
      if (state.revision !== expectedRevision) {
        throw new Error('pipeline_parallel_revision_conflict')
      }
      return this.write(state, next, changed)
    })
  }

  reserve(
    scope: ParallelScope,
    expectedRevision: number,
    fence?: ParallelRunFence
  ): ParallelAttempt[] {
    return this.transaction(() => {
      const state = this.require(scope)
      if (
        this.encode(state.owner ?? null) !== this.encode(this.assertOwner(scope, fence) ?? null)
      ) {
        throw new Error('pipeline_parallel_owner_changed')
      }
      if (state.revision !== expectedRevision) {
        throw new Error('pipeline_parallel_revision_conflict')
      }
      const { attempts, branches, changed } = reserveParallelBranches(state, this.encode)
      if (changed.length > 0) {
        this.write(state, branches, changed)
      }
      return attempts
    })
  }

  settle(
    selector: ParallelBranchSelector,
    result: ParallelBranchResult,
    fence?: ParallelRunFence
  ): ParallelState {
    const next = ParallelBranchResult.parse(result)
    return this.update(selector, (attempt) => {
      if (
        fence &&
        this.assertOwner(selector.scope, fence)?.invocationId !== attempt.ownerInvocationId
      ) {
        throw new Error('pipeline_parallel_owner_changed')
      }
      if (this.encode(attempt.result) === this.encode(next)) {
        return attempt
      }
      if (attempt.result.state !== 'unknown' || (next.state === 'complete' && !attempt.workspace)) {
        throw new Error('pipeline_parallel_receipt_conflict')
      }
      return { ...attempt, result: next }
    })
  }

  bindWorkspace(selector: ParallelBranchSelector, binding: ParallelWorkspaceBinding): void {
    const workspace = ParallelWorkspaceBinding.parse(binding)
    this.update(selector, (attempt) => {
      assertParallelWorkspace(attempt, workspace)
      if (attempt.workspace && this.encode(attempt.workspace) === this.encode(workspace)) {
        return attempt
      }
      if (attempt.workspace || attempt.result.state !== 'unknown') {
        throw new Error('pipeline_parallel_workspace_conflict')
      }
      return { ...attempt, workspace }
    })
  }

  bindCommand(
    selector: ParallelBranchSelector,
    command: ParallelCommandBinding,
    fence: ParallelRunFence
  ): void {
    this.update(selector, (attempt) => {
      this.assertOwner(selector.scope, fence)
      if (
        attempt.ownerInvocationId !== fence.invocationId ||
        !commandBindingMatches(attempt, command) ||
        attempt.result.state !== 'unknown' ||
        (attempt.command && this.encode(attempt.command) !== this.encode(command))
      ) {
        throw new Error('pipeline_parallel_command_binding_conflict')
      }
      return attempt.command ? attempt : { ...attempt, command }
    })
  }

  mutateAttempt(
    selector: ParallelBranchSelector,
    mutation: ParallelAttemptMutation,
    fence?: ParallelRunFence
  ) {
    return this.update(selector, (attempt, revision) =>
      applyParallelAttemptMutation(
        attempt,
        mutation,
        revision,
        fence && this.assertOwner(selector.scope, fence)?.invocationId
      )
    )
  }

  preserve(
    selector: ParallelBranchSelector,
    disposition: ParallelUnknownDisposition,
    expectedRevision: number
  ): ParallelState {
    const decision = ParallelUnknownDisposition.parse(disposition)
    return this.update(selector, (attempt, revision) => {
      if (attempt.disposition?.decisionId === decision.decisionId) {
        return attempt
      }
      if (revision !== expectedRevision) {
        throw new Error('pipeline_parallel_revision_conflict')
      }
      if (attempt.disposition || attempt.result.state !== 'unknown') {
        throw new Error('pipeline_parallel_disposition_conflict')
      }
      return { ...attempt, disposition: decision }
    })
  }

  facts(runId: string, after: number, limit: number) {
    return this.branchFacts.facts(runId, after, limit)
  }

  private require(scope: ParallelScope): ParallelState {
    const state = this.read(scope)
    if (!state) {
      throw new Error('pipeline_parallel_visit_missing')
    }
    return state
  }

  private assertOwner(scope: ParallelScope, fence?: ParallelRunFence) {
    return assertParallelJournalOwner(this.readNativeRun, scope, fence)
  }

  private update(
    selector: ParallelBranchSelector,
    modify: (attempt: ParallelAttempt, revision: number) => ParallelAttempt
  ): ParallelState {
    return this.transaction(() => {
      const state = this.require(selector.scope)
      const branch = state.branches.find(({ key }) => key === selector.key)
      if (!branch?.attempt || this.encode(branch.attempt.selector) !== this.encode(selector)) {
        throw new Error('pipeline_parallel_attempt_changed')
      }
      const attempt = modify(branch.attempt, state.revision)
      if (attempt === branch.attempt) {
        return state
      }
      const next = { ...branch, attempt }
      return this.write(
        state,
        state.branches.map((value) => (value === branch ? next : value)),
        [next]
      )
    })
  }

  private write(
    state: ParallelState,
    branches: ParallelBranch[],
    changed: ParallelBranch[]
  ): ParallelState {
    const next = { ...state, revision: state.revision + 1, branches }
    const { runId, visitId } = next.scope
    this.db
      .prepare(`
      INSERT INTO pipeline_parallel_visits (run_id, visit_id, state) VALUES (?, ?, ?)
      ON CONFLICT (run_id, visit_id) DO UPDATE SET state = excluded.state
    `)
      .run(runId, visitId, JSON.stringify(next))
    this.branchFacts.append(runId, visitId, next.revision, changed)
    this.changedRunId = runId
    return next
  }

  private transaction<T>(apply: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    let result: T
    try {
      result = apply()
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      this.changedRunId = undefined
      throw error
    }
    const changed = this.changedRunId
    this.changedRunId = undefined
    if (changed) {
      this.publishChange?.(changed)
    }
    return result
  }
}

export function readParallelVisit(
  db: Database.Database,
  runId: string,
  visitId: string
): ParallelState | undefined {
  const row = db
    .prepare('SELECT state FROM pipeline_parallel_visits WHERE run_id = ? AND visit_id = ?')
    .get(runId, visitId)
  return typeof row?.state === 'string' ? JSON.parse(row.state) : undefined
}
