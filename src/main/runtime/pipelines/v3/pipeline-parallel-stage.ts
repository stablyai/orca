import {
  ParallelBranchResult,
  type ParallelScope,
  type ParallelWorkspaceBinding
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import {
  parallelView,
  type ParallelAttempt,
  type ParallelRunFence
} from './pipeline-parallel-state'

export type ParallelBlocked = Extract<ParallelBranchResult, { state: 'blocked' }>

type ParallelStagePorts = {
  journal: ParallelJournalPort
  fenceSettlement?: boolean
  authorize(attempt: ParallelAttempt, phase: 'place' | 'launch'): Promise<boolean>
  place(attempt: ParallelAttempt): Promise<ParallelWorkspaceBinding | ParallelBlocked>
  execute(
    attempt: ParallelAttempt,
    workspace: ParallelWorkspaceBinding,
    signal?: AbortSignal
  ): Promise<ParallelBranchResult>
}

export class PipelineParallelStage {
  constructor(private readonly ports: ParallelStagePorts) {}

  async advance(
    scope: ParallelScope,
    expectedRevision: number,
    signal?: AbortSignal,
    fence?: ParallelRunFence
  ) {
    const { journal } = this.ports
    if (!signal?.aborted) {
      const attempts = await journal.reserve(scope, expectedRevision, fence)
      const progress = await Promise.allSettled(
        attempts.map((attempt) => this.start(attempt, signal, fence))
      )
      for (const result of progress) {
        if (result.status === 'rejected') {
          throw result.reason
        }
      }
    }
    const state = await journal.read(scope)
    if (!state) {
      throw new Error('pipeline_parallel_visit_missing')
    }
    return parallelView(state)
  }

  private async start(
    attempt: ParallelAttempt,
    signal?: AbortSignal,
    fence?: ParallelRunFence
  ): Promise<void> {
    const { journal, place, execute } = this.ports
    const { selector } = attempt
    const placement = (await this.allowed(attempt, 'place', signal))
      ? await place(attempt).catch(() => undefined)
      : blockedParallelBranch('authority_unavailable')
    if (!placement) {
      return
    }
    if ('state' in placement) {
      await journal.settle(selector, placement)
      return
    }
    await journal.bindWorkspace(selector, placement)
    const placed = { ...attempt, workspace: placement }
    const observed = (await this.allowed(placed, 'launch', signal))
      ? await execute(placed, placement, signal).catch(() => undefined)
      : blockedParallelBranch('authority_unavailable')
    if (observed && observed.state !== 'unknown') {
      await journal.settle(
        selector,
        ParallelBranchResult.parse(observed),
        this.ports.fenceSettlement ? fence : undefined
      )
    }
  }

  private async allowed(
    attempt: ParallelAttempt,
    phase: 'place' | 'launch',
    signal?: AbortSignal
  ): Promise<boolean> {
    return (
      !signal?.aborted &&
      (await this.ports.authorize(attempt, phase).catch(() => false)) &&
      !signal?.aborted
    )
  }
}

export function blockedParallelBranch(reason: ParallelBlocked['reason']): ParallelBlocked {
  return { state: 'blocked', reason, evidence: [], usage: null }
}
